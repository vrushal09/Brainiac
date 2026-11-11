import { build_pr_report } from "@/features/pr/pr_report";
import { handle_route, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const params = new URL(request.url).searchParams;
    return build_pr_report(require_text(params.get("project_id"), "project_id", ID_MAX), require_text(params.get("task_id"), "task_id", ID_MAX));
  });
