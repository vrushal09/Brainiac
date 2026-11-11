import { read_jobs } from "@/features/pr/pr_jobs";
import { start_pr_job } from "@/features/pr/pr_service";
import { get_project, read_task_cache } from "@/features/projects/project_store";
import { server_online } from "@/features/queue/job_queue";
import type { task_item } from "@/shared/types";

const MAX_PER_SWEEP = 2;

// Tasks that qualify for an automatic pull request: yours, not started, not finished, and assigned after the switch was turned on.
export function pick_auto_pr_tasks(tasks: task_item[], since: string, started: Set<string>, limit = MAX_PER_SWEEP): task_item[] {
  return tasks
    .filter((task) => task.owner === "me" && task.status === "todo" && !started.has(task.id) && Boolean(task.assigned_at) && (task.assigned_at as string) > since)
    .sort((a, b) => String(a.assigned_at).localeCompare(String(b.assigned_at)))
    .slice(0, limit);
}

// After a refresh: start working on new tasks by itself when the project has Auto PR switched on. A task that already
// has a pull request job (running, finished or failed) is never started a second time, so a failure is not retried in a loop.
export async function run_auto_pr(project_id: string): Promise<string[]> {
  const item = await get_project(project_id);
  if (!item.auto_pr?.enabled || !(await server_online())) return [];
  const jobs = await read_jobs(project_id);
  const tasks = Object.values(await read_task_cache(project_id)).flatMap((result) => result?.items ?? []);
  const chosen = pick_auto_pr_tasks(tasks, item.auto_pr.since, new Set(Object.keys(jobs)));
  const started: string[] = [];
  for (const task of chosen) {
    try {
      await start_pr_job(project_id, task.id);
      started.push(task.id);
    } catch {
      // already queued, or the task vanished: the next sweep decides again
    }
  }
  return started;
}
