import { CHAT_TEXT_MAX } from "@/config/constants";
import { add_action, add_message, read_chat } from "@/features/chat/chat_store";
import { continue_after_pr } from "@/features/pr/pr_service";
import { get_project } from "@/features/projects/project_store";
import { handle_route, http_error, read_body, require_text } from "@/shared/route_helpers";
import type { chat_action } from "@/shared/types";

export const dynamic = "force-dynamic";

const ID_MAX = 300;
const ACTIONS: chat_action[] = ["stop", "open_anyway"];

type post_body = { project_id: string; task_id: string; text?: string; action?: string };

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const params = new URL(request.url).searchParams;
    const project_id = require_text(params.get("project_id"), "project_id", ID_MAX);
    await get_project(project_id);
    return read_chat(project_id, require_text(params.get("task_id"), "task_id", ID_MAX));
  });

// Your message or button click is only written down here; the Assistant server picks it up and passes it to Claude.
export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<post_body>(request);
    const project_id = require_text(body.project_id, "project_id", ID_MAX);
    const task_id = require_text(body.task_id, "task_id", ID_MAX);
    await get_project(project_id);
    if (body.action !== undefined) {
      const action = ACTIONS.find((candidate) => candidate === body.action);
      if (!action) throw new http_error("unknown action", 400);
      await add_action(project_id, task_id, action);
      return { ok: true };
    }
    const message = await add_message(project_id, task_id, "user", "text", require_text(body.text, "text", CHAT_TEXT_MAX), false);
    await continue_after_pr(project_id, task_id);
    return message;
  });
