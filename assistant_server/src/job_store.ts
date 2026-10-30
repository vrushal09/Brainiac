import { rm } from "node:fs/promises";
import path from "node:path";
import { get_data_dir, read_json, write_json } from "@/shared/data_store";
import { job_file, list_queue_jobs, type queue_job } from "@/features/queue/job_queue";

const DONE_KEEP_MS = 86_400_000;
const FAILED_KEEP_MS = 7 * 86_400_000;

// The server is the only writer of a job once it exists, so a plain read, merge and write is safe.
export async function update_queue_job(id: string, patch: Partial<queue_job>): Promise<queue_job | null> {
  const current = await read_json<queue_job | null>(job_file(id), null);
  if (!current) return null;
  const next = { ...current, ...patch };
  await write_json(job_file(id), next);
  return next;
}

// Old finished jobs are removed so the queue folder stays small.
export async function prune_jobs(): Promise<void> {
  const now = Date.now();
  for (const job of await list_queue_jobs()) {
    const age = now - Date.parse(job.finished_at ?? job.created_at);
    const expired = (job.status === "done" && age > DONE_KEEP_MS) || (job.status === "failed" && age > FAILED_KEEP_MS);
    if (expired) await rm(path.join(get_data_dir(), job_file(job.id)), { force: true });
  }
}
