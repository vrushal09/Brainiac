import { as_build_settings } from "@/features/projects/build_settings";
import { as_slack_webhook, as_test_settings, webhook_hint } from "@/features/projects/test_settings";
import { create_project, delete_project, get_project, list_projects, set_auto_pr, update_project } from "@/features/projects/project_store";
import { PROJECT_DESCRIPTION_MAX, PROJECT_LOGO_MAX_CHARS, PROJECT_NAME_MAX } from "@/config/constants";
import { get_active_device } from "@/shared/device_store";
import { handle_route, http_error, read_body, require_text } from "@/shared/route_helpers";
import type { project } from "@/shared/types";

export const dynamic = "force-dynamic";

// A logo is a small image sent as a data URL; anything else (or anything huge) is refused.
const LOGO_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const as_logo = (value: unknown): string | null => {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > PROJECT_LOGO_MAX_CHARS || !LOGO_PATTERN.test(value)) throw new http_error("logo must be a small png, jpeg or webp image", 400);
  return value;
};

const id_of = (request: Request) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) throw new http_error("id is required", 400);
  return id;
};

// One project when ?id= is given, otherwise the whole list.
export const GET = (request: Request) =>
  handle_route(request, async () => {
    const id = new URL(request.url).searchParams.get("id");
    // The Slack webhook is a secret: the page is told only whether one is set.
    const hide = <T extends project>(item: T) => ({ ...item, slack_webhook: undefined, slack_webhook_info: webhook_hint(item.slack_webhook) });
    return id ? hide(await get_project(id)) : (await list_projects()).map(hide);
  });

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<project>(request);
    const description = typeof body.description === "string" ? body.description.trim().slice(0, PROJECT_DESCRIPTION_MAX) : "";
    return create_project(require_text(body.name, "name", PROJECT_NAME_MAX), require_text(body.folder_path, "folder_path", 500), description, as_logo(body.logo));
  });

// Renames the project, edits its description or logo, and/or marks the connect step finished (connected or skipped).
export const PATCH = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<project>(request);
    const change: Partial<project> = {};
    if (body.name !== undefined) change.name = require_text(body.name, "name", PROJECT_NAME_MAX);
    if (typeof body.description === "string") change.description = body.description.trim().slice(0, PROJECT_DESCRIPTION_MAX);
    if (body.logo !== undefined) change.logo = as_logo(body.logo);
    if (body.setup_done === true) change.setup_done = true;
    if (body.build !== undefined) change.build = as_build_settings(body.build);
    if (body.tests !== undefined) change.tests = as_test_settings(body.tests);
    const webhook = (body as { slack_webhook?: unknown }).slack_webhook;
    if (webhook !== undefined) change.slack_webhook = as_slack_webhook(webhook);
    const auto_pr = (body as { auto_pr?: unknown }).auto_pr; // the page sends true or false
    if (typeof auto_pr === "boolean") await set_auto_pr(id_of(request), auto_pr);
    const saved = Object.keys(change).length ? await update_project(id_of(request), change) : await get_project(id_of(request));
    // Mirror updated project settings (e.g., auto_pr, build, tests) to this project's bound Build device.
    const bound = await get_active_device(saved.id).catch(() => null);
    if (bound) {
      await fetch(`${bound.url}/api/build/sync_project`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bound.token}` },
        body: JSON.stringify(saved),
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      }).catch(() => undefined);
    }
    return saved;
  });

export const DELETE = (request: Request) =>
  handle_route(request, async () => {
    await delete_project(id_of(request));
    return { ok: true };
  });
