import { read_chat } from "@/features/chat/chat_store";
import { get_project } from "@/features/projects/project_store";
import { find_task } from "@/features/tasks/task_service";
import { http_error } from "@/shared/route_helpers";
import { read_jobs } from "./pr_jobs";

// The Report button: one clear page about a finished pull request. What the issue was, who it is assigned to and when,
// how it was solved, what is left, and how to look at the result. Built from what the Assistant already recorded.
export async function build_pr_report(project_id: string, task_id: string) {
  const item = await get_project(project_id);
  const job = (await read_jobs(project_id))[task_id];
  const task = await find_task(project_id, task_id);
  if (!task || !job) throw new http_error("there is no pull request for this task yet", 404);
  const chat = await read_chat(project_id, task_id).catch(() => ({ messages: [], actions: [] }));
  const said = chat.messages.filter((message) => message.role === "assistant" && message.kind === "text").pop()?.text ?? "";
  const owner_name = task.source === "slack" ? item.slack?.user_name : item.plane?.user_name;
  const report = job.report ?? null;
  return {
    task: { id: task.id, title: task.title, summary: task.summary, origin: task.origin, url: task.url, source: task.source, status: task.status, priority: task.priority, due_at: task.due_at },
    assigned: { to: owner_name || "You", at: task.assigned_at ?? null, why: task.reason },
    timeline: { started_at: job.started_at, raised_at: job.finished_at, merged_at: job.merged_at ?? null },
    pr: { url: job.pr_url, branch: job.branch, status: job.status, merged: Boolean(job.merged_at) },
    // Older pull requests have no saved report: fall back to the last thing Claude said.
    solution: report?.solution || said.slice(0, 2500),
    remaining: report ? report.remaining : null, // null: not recorded (made before reports existed)
    files: report?.files ?? [],
    stats: report?.tests ?? null,
    gate: job.gate ?? null,
    rounds: report?.rounds ?? 1,
    tests: (job.tests?.results ?? []).map((result) => ({ name: result.name, status: result.status, summary: result.summary })),
    preview: job.preview ? { status: job.preview.status, message: job.preview.message, url: job.preview.url, public_url: job.preview.public_url ?? null, outdated: job.preview.outdated } : null,
  };
}

export type pr_report_view = Awaited<ReturnType<typeof build_pr_report>>;
