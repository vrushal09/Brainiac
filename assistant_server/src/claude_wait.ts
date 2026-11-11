import { read_jobs, update_job } from "@/features/pr/pr_jobs";
import { list_projects } from "@/features/projects/project_store";
import { enqueue_job, is_active_job, list_queue_jobs, type queue_job } from "@/features/queue/job_queue";
import { unavailable_kind_of } from "@/shared/claude_limit_text";
import { check_resume, end_pause, read_pause } from "@/shared/claude_pause";
import { update_queue_job } from "./job_store.ts";
import { log } from "./log.ts";
import { needs_claude } from "./scheduler.ts";

const LEFT_OUT_WITHIN_MS = 3 * 86_400_000; // older failures are left alone: you have likely moved on
export const WAITING_MESSAGE = "Waiting for Claude: it starts again by itself when the limit resets or you switch account.";

const recent = (at: string | null) => Boolean(at) && Date.now() - Date.parse(at!) < LEFT_OUT_WITHIN_MS;
const has_active = (jobs: queue_job[], type: queue_job["type"], key: string) => jobs.some((job) => job.type === type && job.key === key && is_active_job(job));

// Jobs that failed because Claude hit its limit or was signed out, from before the Assistant waited for Claude.
// They are put back in the queue once, so they run when Claude works again.
export async function requeue_left_out(): Promise<number> {
  let count = 0;
  const jobs = await list_queue_jobs();
  for (const job of jobs) {
    if (job.status !== "failed" || !recent(job.finished_at) || !unavailable_kind_of(job.message ?? "")) continue;
    if (has_active(jobs, job.type, job.key)) continue;
    await update_queue_job(job.id, { status: "queued", attempts: 0, not_before: null, message: WAITING_MESSAGE, finished_at: null });
    job.status = "queued";
    count++;
  }
  // A pull request records its own failure; its queue job ended normally.
  for (const project of await list_projects().catch(() => [])) {
    const records = await read_jobs(project.id).catch(() => ({}));
    for (const [task_id, record] of Object.entries(records)) {
      if (record.status !== "failed" || !recent(record.finished_at) || !unavailable_kind_of(record.message ?? "")) continue;
      const key = `${project.id}:${task_id}`;
      if (has_active(jobs, "create_pr", key)) continue;
      await enqueue_job({ type: "create_pr", project_id: project.id, key, payload: { task_id } });
      await update_job(project.id, task_id, { status: "queued", step: null, waiting_for: null, message: WAITING_MESSAGE, finished_at: null });
      count++;
    }
  }
  if (count) await log(`put ${count} job(s) that stopped on a Claude limit back in the queue`);
  return count;
}

// While paused, looks every half minute whether Claude works again. Returns true when the waiting jobs may start.
export async function watch_pause(): Promise<boolean> {
  if (!(await read_pause())) return false;
  const check = await check_resume();
  if (!check.resume) return false;
  await requeue_left_out().catch(() => 0);
  const waiting = (await list_queue_jobs()).filter((job) => job.status === "queued" && needs_claude(job)).length;
  await end_pause(check.why, waiting);
  await log(`Claude works again (${check.why}); ${waiting} waiting job(s)`);
  return true;
}
