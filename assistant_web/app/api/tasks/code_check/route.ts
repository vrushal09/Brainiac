import { complete_from_check, dismiss_finding, read_code_check, request_code_check } from "@/features/tasks/code_check";
import { handle_route, http_error, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;
const param = (request: Request, name: string) => require_text(new URL(request.url).searchParams.get(name), name, ID_MAX);

// The last check against the code: progress while it runs, then one finding per open task.
export const GET = (request: Request) => handle_route(request, async () => read_code_check(param(request, "project_id")));

// Starts a check. The Assistant server does it in the background; the page follows along.
export const POST = (request: Request) => handle_route(request, async () => (await request_code_check(param(request, "project_id"))).check);

// action=complete marks the task completed (in Plane too); action=dismiss hides it from the list.
export const PATCH = (request: Request) =>
  handle_route(request, async () => {
    const action = new URL(request.url).searchParams.get("action");
    const project_id = param(request, "project_id");
    const task_id = param(request, "task_id");
    if (action === "complete") return complete_from_check(project_id, task_id);
    if (action === "dismiss") return dismiss_finding(project_id, task_id);
    throw new http_error("unknown action", 400);
  });
