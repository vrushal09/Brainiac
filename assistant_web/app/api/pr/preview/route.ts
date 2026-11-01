import { start_preview, stop_preview } from "@/features/pr/pr_service";
import { handle_route, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

type preview_body = { project_id: string; task_id: string };

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<preview_body>(request);
    return start_preview(require_text(body.project_id, "project_id", ID_MAX), require_text(body.task_id, "task_id", ID_MAX));
  });

export const DELETE = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<preview_body>(request);
    return stop_preview(require_text(body.project_id, "project_id", ID_MAX), require_text(body.task_id, "task_id", ID_MAX));
  });
