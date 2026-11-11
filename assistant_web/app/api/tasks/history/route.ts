import { read_history } from "@/features/tasks/task_history";
import { handle_route, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

// Which tasks can be undone, and what the last change was, so the page can offer Undo.
export const GET = (request: Request) =>
  handle_route(request, async () => {
    const project_id = require_text(new URL(request.url).searchParams.get("project_id"), "project_id", 100);
    const history = await read_history(project_id);
    return Object.fromEntries(
      Object.entries(history)
        .filter(([, entries]) => entries.length)
        .map(([task_id, entries]) => [task_id, { count: entries.length, at: entries[entries.length - 1].at, source: entries[entries.length - 1].source, note: entries[entries.length - 1].note }]),
    );
  });
