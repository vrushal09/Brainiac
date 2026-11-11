import { post_report_to_slack } from "@/features/pr/report_delivery";
import { handle_route, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

// Posts the report to the Slack webhook saved for this project. One tap, nothing automatic.
export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ project_id: string; task_id: string }>(request);
    return post_report_to_slack(require_text(body.project_id, "project_id", ID_MAX), require_text(body.task_id, "task_id", ID_MAX));
  });
