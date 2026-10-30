import { get_project, read_task_cache } from "@/features/projects/project_store";
import { enqueue_job, list_queue_jobs, is_active_job, server_online } from "@/features/queue/job_queue";
import { http_error } from "@/shared/route_helpers";
import type { pr_job } from "@/shared/types";
import { read_jobs } from "./pr_jobs";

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
    if (jobs[task_id]?.status === "running") continue;
    jobs[task_id] = waiting_job(task_id, job.created_at, online);
  }
  return jobs;
}
