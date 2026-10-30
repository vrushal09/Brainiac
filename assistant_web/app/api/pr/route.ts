import { list_pr_jobs, start_pr_job } from "@/features/pr/pr_service";
import { handle_route, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

type start_body = { project_id: string; task_id: string };

export const GET = (request: Request) =>
  handle_route(request, () => list_pr_jobs(require_text(new URL(request.url).searchParams.get("project_id"), "project_id", ID_MAX)));

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<start_body>(request);
    return start_pr_job(require_text(body.project_id, "project_id", ID_MAX), require_text(body.task_id, "task_id", ID_MAX));
  });
