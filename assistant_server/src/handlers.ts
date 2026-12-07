import { randomBytes } from "node:crypto";
import { get_access_token } from "@/features/oauth/token_store";
import { find_plane_ref, push_to_plane } from "@/features/plane/plane_sync";
import { plane_http_error } from "@/features/plane/plane_api";
import { update_job } from "@/features/pr/pr_jobs";
import { read_jobs } from "@/features/pr/pr_jobs";
import { run_follow_up, run_pr_job } from "@/features/pr/pr_pipeline";
import { run_preview } from "@/features/pr/preview_runner";
import type { queue_job } from "@/features/queue/job_queue";
import { get_project, read_task_cache, update_task_cache } from "@/features/projects/project_store";
import { run_auto_pr } from "@/features/tasks/auto_pr";
import { run_code_check } from "@/features/tasks/code_check";
import { mark_synced } from "@/features/tasks/task_edits";
import { refresh_source } from "@/features/tasks/task_service";
import type { task_edit, task_source } from "@/shared/types";

const JOB_ID_BYTES = 4;
const MAX_ATTEMPTS = 4;
const RETRY_BASE_MS = 5_000;

// A problem that may pass by itself: no network, Plane having a bad moment, or being asked too often.
export function is_temporary(error: unknown): boolean {
  if (error instanceof plane_http_error) return error.status >= 500 || error.status === 429;
  const text = String((error as Error)?.message ?? error);
  return error instanceof TypeError || /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/.test(text);
}

export const retry_delay_ms = (attempts: number) => RETRY_BASE_MS * 3 ** (attempts - 1);
export const can_retry = (attempts: number) => attempts < MAX_ATTEMPTS;

// Makes the pull request. The step by step progress is written to the same record the page reads.
async function create_pr(job: queue_job): Promise<void> {
  const task_id = String(job.payload.task_id);
  const item = await get_project(job.project_id);
  const cache = await read_task_cache(job.project_id);
  const task = Object.values(cache)
    .flatMap((result) => result?.items ?? [])
    .find((candidate) => candidate.id === task_id);
  if (!task) {
    const now = new Date().toISOString();
    await update_job(job.project_id, task_id, { status: "failed", step: null, message: "The task is gone, refresh the task list.", started_at: now, finished_at: now });
    return;
  }
  await update_job(job.project_id, task_id, {
    status: "running",
    step: "preparing",
    message: null,
    waiting_for: null,
    pr_url: null,
    branch: null,
    tests: null,
    merged_at: null,
    started_at: new Date().toISOString(),
    finished_at: null,
  });
  await run_pr_job(item, task, randomBytes(JOB_ID_BYTES).toString("hex"));
}

// Picks up what you wrote in the chat after the pull request was opened.
async function follow_up(job: queue_job): Promise<void> {
  const task_id = String(job.payload.task_id);
  const item = await get_project(job.project_id);
  const pr = (await read_jobs(job.project_id))[task_id];
  const cache = await read_task_cache(job.project_id);
  const task = Object.values(cache)
    .flatMap((result) => result?.items ?? [])
    .find((candidate) => candidate.id === task_id);
  if (!pr || !task || pr.merged_at) return;
  await run_follow_up(item, task, pr, randomBytes(JOB_ID_BYTES).toString("hex"));
}

// Builds and serves the latest push of a pull request. Nothing to do if you stopped it or merged while it waited.
async function preview(job: queue_job): Promise<void> {
  const item = await get_project(job.project_id);
  const pr = (await read_jobs(job.project_id))[String(job.payload.task_id)];
  if (!pr?.branch || pr.merged_at || pr.preview?.status !== "building") return;
  await run_preview(item, pr, randomBytes(JOB_ID_BYTES).toString("hex"));
}

// Fetches a source and has Claude analyse it, then saves the result for the page.
async function analyze(job: queue_job): Promise<void> {
  const source = job.payload.source as task_source;
  await refresh_source(job.project_id, source);
  // Only Plane tasks assigned to you and moved to In Progress trigger automatic PRs.
  if (source === "plane") await run_auto_pr(job.project_id).catch(() => undefined);
}

// Has Claude read the code and say which open tasks are already built. Only reads; you decide what to mark completed.
async function code_check(job: queue_job): Promise<void> {
  await run_code_check(job.project_id);
}

// Sends one hand edit to Plane and records it in the saved tasks, so the page and Plane agree.
async function sync_to_provider(job: queue_job): Promise<void> {
  const task_id = String(job.payload.task_id);
  const edit = job.payload.edit as task_edit;
  const project = await get_project(job.project_id);
  if (!project.plane) throw new Error("Plane is not connected for this project.");
  const token = await get_access_token(project.id, "plane");

  const cache = await read_task_cache(project.id);
  const known = cache.plane?.items.find((candidate) => candidate.id === task_id);
  const ref = known?.plane_ref ?? (await find_plane_ref(token, project.plane, task_id));
  if (!ref) throw new Error("Plane could not find this work item. It may have been deleted.");

  await push_to_plane(token, ref, task_id, {
    state_id: edit.state_id,
    status: edit.status,
    due_at: edit.due_at,
    assignee: edit.owner === "me" ? project.plane.user_id : undefined,
  });

  await update_task_cache(project.id, (current) => {
    const result = current.plane;
    const task = result?.items.find((candidate) => candidate.id === task_id);
    if (!result || !task) return current;
    task.plane_ref = ref;
    if (edit.state_id) {
      task.state_id = edit.state_id;
      const state = Object.values(result.states ?? {}).flat().find((candidate) => candidate.id === edit.state_id);
      if (state) task.stage = state.name;
    }
    if (edit.status) task.status = edit.status;
    if (edit.due_at !== undefined) task.due_at = edit.due_at;
    if (edit.owner === "me") task.owner = "me";
    return current;
  });
  await mark_synced(project.id, task_id, edit);
}

export const HANDLERS: Record<queue_job["type"], (job: queue_job) => Promise<void>> = { create_pr, follow_up, preview, analyze, code_check, sync_to_provider };
