import { rm } from "node:fs/promises";
import path from "node:path";
import { get_access_token } from "@/features/oauth/token_store";
import { is_valid_slug, list_workspace_projects, parse_slugs } from "@/features/plane/plane_tasks";
import { get_project, list_projects, update_project, update_task_cache } from "@/features/projects/project_store";
import { enqueue_job } from "@/features/queue/job_queue";
import { get_data_dir } from "@/shared/data_store";
import { get_active_device } from "@/shared/device_store";
import { handle_route, http_error, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 200;

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const project_id = require_text(new URL(request.url).searchParams.get("project_id"), "project_id", ID_MAX);
    const current = await get_project(project_id);
    if (!current.plane) throw new http_error("Plane is not connected for this project.", 400);

    const token = await get_access_token(project_id, "plane");
    const env_slugs = parse_slugs(process.env.PLANE_WORKSPACE_SLUG ?? "").filter(is_valid_slug);
    const slugs = [...new Set([...current.plane.workspace_slugs, ...env_slugs])];
    if (!slugs.length) throw new http_error("Set PLANE_WORKSPACE_SLUG in .env.local to list Plane projects.", 400);
    const [plane_projects, all_projects] = await Promise.all([list_workspace_projects(token, slugs), list_projects()]);

    // Show which Plane projects are already assigned to other Assistant projects so they never overlap.
    const used_map = new Map<string, string>();
    for (const other of all_projects) {
      if (other.id === current.id || !other.plane) continue;
      for (const idf of other.plane.projects) {
        for (const s of other.plane.workspace_slugs) {
          used_map.set(`${s.toLowerCase()}:${idf.toLowerCase()}`, other.name);
        }
      }
    }

    const selected_identifier = current.plane.projects[0] ?? null;
    const selected_slug = current.plane.workspace_slugs[0] ?? null;

    return {
      selected: selected_identifier ? { slug: selected_slug, identifier: selected_identifier, name: current.plane.project_name ?? selected_identifier } : null,
      projects: plane_projects.map((p) => ({
        ...p,
        used_by: used_map.get(`${p.slug.toLowerCase()}:${p.identifier.toLowerCase()}`) ?? null,
      })),
    };
  });

export const PATCH = (request: Request) =>
  handle_route(request, async () => {
    const project_id = require_text(new URL(request.url).searchParams.get("project_id"), "project_id", ID_MAX);
    const current = await get_project(project_id);
    if (!current.plane) throw new http_error("Plane is not connected for this project.", 400);

    const body = await read_body<{ slug?: string; identifier?: string; name?: string }>(request);
    const slug = require_text(body.slug, "slug", 100);
    const identifier = require_text(body.identifier, "identifier", 40);
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : identifier;
    if (!is_valid_slug(slug)) throw new http_error("Invalid workspace slug.", 400);

    // Prevent accidental overlap with another Assistant project.
    const others = await list_projects();
    const conflict = others.find(
      (other) =>
        other.id !== current.id &&
        other.plane?.workspace_slugs.some((s) => s.toLowerCase() === slug.toLowerCase()) &&
        other.plane?.projects.some((p) => p.toLowerCase() === identifier.toLowerCase()),
    );
    if (conflict) {
      throw new http_error(`Plane project ${identifier} is already connected to "${conflict.name}". Disconnect it there first to avoid overlapping tasks.`, 409);
    }

    const updated = await update_project(project_id, {
      plane: {
        ...current.plane,
        workspace_slugs: [slug],
        projects: [identifier],
        project_name: name,
      },
    });

    // Clear stale Plane cache and seen baseline so only the newly selected Plane project's tasks appear.
    await update_task_cache(project_id, (cache) => {
      const next = { ...cache };
      delete next.plane;
      return next;
    });
    await rm(path.join(get_data_dir(), `task_seen/${project_id}.json`), { force: true }).catch(() => undefined);

    // Mirror selected Plane project & credentials to this project's bound remote Build device (if any).
    const bound = await get_active_device(project_id).catch(() => null);
    if (bound) {
      await fetch(`${bound.url}/api/build/sync_project`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bound.token}` },
        body: JSON.stringify(updated),
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      }).catch(() => undefined);
      if (process.env.PLANE_API_KEY) {
        await fetch(`${bound.url}/api/build/sync_env`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${bound.token}` },
          body: JSON.stringify({
            PLANE_API_KEY: process.env.PLANE_API_KEY,
            PLANE_WORKSPACE_SLUG: slug,
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(4_000),
        }).catch(() => undefined);
      }
      await fetch(`${bound.url}/api/build/sync_plane`, {
        method: "POST",
        headers: { authorization: `Bearer ${bound.token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      }).catch(() => undefined);
    }

    await enqueue_job({ type: "analyze", project_id, key: `${project_id}:plane`, payload: { source: "plane" } }).catch(() => undefined);
    return updated;
  });
