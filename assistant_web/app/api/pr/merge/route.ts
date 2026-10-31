import { merge_pr } from "@/features/pr/pr_service";
import { handle_route, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ project_id: string; task_id: string }>(request);
    return merge_pr(require_text(body.project_id, "project_id", ID_MAX), require_text(body.task_id, "task_id", ID_MAX));
  });
