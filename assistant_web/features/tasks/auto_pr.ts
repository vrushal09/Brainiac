import { read_jobs } from "@/features/pr/pr_jobs";
import { start_pr_job } from "@/features/pr/pr_service";
import { get_project, read_task_cache } from "@/features/projects/project_store";
import { server_online } from "@/features/queue/job_queue";
import type { task_item } from "@/shared/types";

const MAX_PER_SWEEP = 2;

// Tasks that qualify for an automatic pull request: Plane tasks assigned to you, moved to In Progress
// after the switch was turned on, and without an existing PR job.
export function pick_auto_pr_tasks(tasks: task_item[], since: string, started: Set<string>, limit = MAX_PER_SWEEP): task_item[] {
  return tasks
    .filter((task) => {
      if (task.source !== "plane" || task.owner !== "me" || task.status !== "in_progress") return false;
      if (started.has(task.id)) return false;
      const moved_at = task.in_progress_at ?? task.updated_at;
      return Boolean(moved_at) && (moved_at as string) > since;
    })
    .sort((a, b) => String(a.in_progress_at ?? a.updated_at).localeCompare(String(b.in_progress_at ?? b.updated_at)))
    .slice(0, limit);
}

// After a Plane refresh: automatically start working on Plane tasks assigned to you and put on In Progress.
// Once the PR is opened, the pipeline marks the task completed in Plane.
// A task that already has a pull request job (running, finished or failed) is never started a second time.
export async function run_auto_pr(project_id: string): Promise<string[]> {
  const item = await get_project(project_id);
  if (!item.plane || !(await server_online())) return [];
  const jobs = await read_jobs(project_id);
  const plane_tasks = (await read_task_cache(project_id)).plane?.items ?? [];
  const since = item.auto_pr?.since ?? item.created_at;
  const chosen = pick_auto_pr_tasks(plane_tasks, since, new Set(Object.keys(jobs)));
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
