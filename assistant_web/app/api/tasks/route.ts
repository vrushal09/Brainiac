import { read_task_cache } from "@/features/projects/project_store";
import { apply_edits_to_cache, read_task_edits } from "@/features/tasks/task_edits";
import { request_refresh, undo_task, update_task } from "@/features/tasks/task_service";
import { handle_route, http_error, read_body, require_text } from "@/shared/route_helpers";
import type { task_source } from "@/shared/types";

export const dynamic = "force-dynamic";

const SOURCES: task_source[] = ["slack", "plane", "sessions"];
const ID_MAX = 100;

const project_id_of = (request: Request) =>
  require_text(new URL(request.url).searchParams.get("project_id"), "project_id", ID_MAX);

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const project_id = project_id_of(request);
    return apply_edits_to_cache(await read_task_cache(project_id), await read_task_edits(project_id));
  });

// Queues the source fetch plus Claude analysis for the server (a minute or two); the page follows the job.
export const POST = (request: Request) =>
  handle_route(request, async () => {
    const source = new URL(request.url).searchParams.get("source") as task_source;
    if (!SOURCES.includes(source)) throw new http_error("unknown source", 400);
    const project_id = project_id_of(request);
    return request_refresh(project_id, source);
  });

// Status, due day and completion day are edited by hand. Plane tasks are queued to update in Plane too; the rest stay local.
export const PATCH = (request: Request) =>
  handle_route(request, async () => {
    const params = new URL(request.url).searchParams;
    const task_id = require_text(params.get("task_id"), "task_id", ID_MAX * 3);
    if (params.get("undo") === "1") return undo_task(project_id_of(request), task_id);
    return update_task(project_id_of(request), task_id, await read_body<Record<string, unknown>>(request));
  });
