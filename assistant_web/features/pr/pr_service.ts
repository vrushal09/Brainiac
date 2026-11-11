import { get_project, read_task_cache } from "@/features/projects/project_store";
import { enqueue_job, list_queue_jobs, is_active_job, server_online } from "@/features/queue/job_queue";
import { http_error } from "@/shared/route_helpers";
import type { pr_job } from "@/shared/types";
import { add_message } from "@/features/chat/chat_store";
import { emit_event } from "@/shared/events";
import { auto_move } from "@/features/tasks/auto_status";
import { git, gh } from "./command_runner";
import { read_jobs, update_job } from "./pr_jobs";
import { port_open, remove_preview, stop_process } from "./preview_runner";

const WAITING = "Waiting for the Assistant server to start.";

// The task is looked up here by id, never taken from the browser, so the page cannot inject its own task text.
// The pull request itself is made by the Assistant server; closing or refreshing the page does not stop it.
export async function start_pr_job(project_id: string, task_id: string): Promise<pr_job> {
  await get_project(project_id);
  const cache = await read_task_cache(project_id);
  const found = Object.values(cache)
    .flatMap((result) => result?.items ?? [])
    .some((candidate) => candidate.id === task_id);
  if (!found) throw new http_error("task not found, refresh the task list", 404);

  const { job, added } = await enqueue_job({ type: "create_pr", project_id, key: `${project_id}:${task_id}`, payload: { task_id } });
  if (!added) throw new http_error("a pull request is already being created for this task", 409);
  return waiting_job(task_id, job.created_at, await server_online());
}

// A message written after the pull request was opened is picked up by a follow-up run on the same branch.
// While a run is going on, it reads the message itself.
export async function continue_after_pr(project_id: string, task_id: string): Promise<void> {
  const job = (await read_jobs(project_id))[task_id];
  if (job?.status !== "done" || !job.pr_url || job.merged_at) return;
  await enqueue_job({ type: "follow_up", project_id, key: `${project_id}:${task_id}`, payload: { task_id } });
}

const waiting_job = (task_id: string, at: string, online: boolean): pr_job => ({
  task_id,
  status: "queued",
  step: null,
  message: online ? null : WAITING,
  pr_url: null,
  branch: null,
  started_at: at,
  finished_at: null,
});

// What the page shows: the server's own records, plus a "queued" entry for pull requests it has not picked up yet.
export async function list_pr_jobs(project_id: string): Promise<Record<string, pr_job>> {
  const jobs = await read_jobs(project_id);
  const online = await server_online();
  for (const job of await list_queue_jobs()) {
    if (job.type !== "create_pr" || job.project_id !== project_id || !is_active_job(job)) continue;
    const task_id = String(job.payload.task_id);
    if (jobs[task_id]?.status === "running" || jobs[task_id]?.status === "needs_input") continue;
    const own = jobs[task_id];
    const paused_note = own?.status === "queued" && own.message?.startsWith("Waiting for Claude") ? own.message : null; // keep "waiting for the limit"
    jobs[task_id] = { ...waiting_job(task_id, job.created_at, online), ...(paused_note ? { message: paused_note } : {}) };
  }
  // A restart or reboot ends a preview without anyone being told, so ask it.
  for (const job of Object.values(jobs)) {
    if (job.preview?.status === "ready" && !(job.preview.port && (await port_open(job.preview.port)))) job.preview = { ...job.preview, status: "stopped", url: null };
  }
  return jobs;
}

const preview_running = async (project_id: string, task_id: string) =>
  (await list_queue_jobs()).some((job) => job.type === "preview" && job.key === `${project_id}:${task_id}` && job.status === "running");

// Builds the latest push in its own worktree and serves it. The Assistant server does the work; the page follows along.
export async function start_preview(project_id: string, task_id: string): Promise<pr_job> {
  await get_project(project_id);
  const job = (await read_jobs(project_id))[task_id];
  if (job?.status !== "done" || !job.pr_url || !job.branch) throw new http_error("there is no pull request to preview for this task", 404);
  if (job.merged_at) throw new http_error("this pull request is already merged", 409);
  const { added } = await enqueue_job({ type: "preview", project_id, key: `${project_id}:${task_id}`, payload: { task_id } });
  if (!added) return job;
  const message = (await server_online()) ? "Waiting to build" : WAITING;
  const last = job.preview;
  return update_job(project_id, task_id, {
    preview: { status: "building", message, url: null, port: last?.port ?? null, pid: last?.pid ?? null, helper_pids: last?.helper_pids ?? [], sha: last?.sha ?? null, built_sha: last?.built_sha ?? null, built_settings: last?.built_settings ?? null, worktree: last?.worktree ?? null, outdated: false },
  });
}

// Stops the preview and deletes its worktree, so it takes no memory or disk until you ask for it again.
// Deleting the dependencies can take minutes, so the page gets its answer as soon as the preview is stopped.
export async function stop_preview(project_id: string, task_id: string): Promise<pr_job> {
  const item = await get_project(project_id);
  const job = (await read_jobs(project_id))[task_id];
  if (!job?.preview) throw new http_error("this task has no preview", 404);
  if (await preview_running(project_id, task_id)) throw new http_error("the preview is still building, stop it when it is done", 409);
  const preview = job.preview;
  await stop_process(preview);
  const stopped = await update_job(project_id, task_id, { preview: null });
  void remove_preview(item.folder_path, preview).then(async (gone) => {
    if (!gone) await add_message(project_id, task_id, "assistant", "status", `The preview folder could not be deleted because Windows still has it open. You can delete it by hand: ${preview.worktree}`);
  }).catch(() => undefined);
  return stopped;
}

// Merges the pull request into its base branch. It runs only when you press the button; the draft is made ready first.
// The branch is deleted with plain git commands, so your own checkout is never switched.
export async function merge_pr(project_id: string, task_id: string): Promise<pr_job> {
  const item = await get_project(project_id);
  const job = (await read_jobs(project_id))[task_id];
  if (!job || job.status !== "done" || !job.pr_url) throw new http_error("there is no pull request to merge for this task", 404);
  if (job.merged_at) throw new http_error("this pull request is already merged", 409);
  if (await preview_running(project_id, task_id)) throw new http_error("a preview is being built, merge when it is done", 409);
  await gh(item.folder_path, "pr", "ready", job.pr_url).catch(() => undefined); // already ready is fine
  await gh(item.folder_path, "pr", "merge", job.pr_url, "--merge");
  if (job.branch) {
    await git(item.folder_path, "push", "origin", "--delete", job.branch).catch(() => undefined);
    await git(item.folder_path, "branch", "-D", job.branch).catch(() => undefined);
  }
  const merged = await update_job(project_id, task_id, { merged_at: new Date().toISOString(), preview: null });
  await add_message(project_id, task_id, "assistant", "status", `Pull request merged: ${job.pr_url}`).catch(() => undefined);
  if (job.preview && !(await remove_preview(item.folder_path, job.preview))) {
    await add_message(project_id, task_id, "assistant", "status", `The preview folder could not be deleted because Windows still has it open. You can delete it by hand: ${job.preview.worktree}`).catch(() => undefined);
  }
  emit_event({ kind: "merged", title: "Pull request merged", body: `Merged into ${item.name}`, project_id, task_id, url: job.pr_url });
  if (await auto_move(project_id, task_id, "done", "Pull request merged")) emit_event({ kind: "done", title: "Task completed", body: `Merged into ${item.name}`, project_id, task_id, toast: false });
  return merged;
}
