import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { get_data_dir, read_json, write_json } from "@/shared/data_store";

// The queue is a folder of small JSON files, one per job. The web app only ever creates a file; from then on the
// Assistant server owns it. So nothing is shared but files, and a job added while the server is off just waits.

export type job_type = "create_pr" | "follow_up" | "preview" | "analyze" | "code_check" | "sync_to_provider";
export type job_status = "queued" | "running" | "done" | "failed";

export type queue_job = {
  id: string;
  type: job_type;
  key: string; // two active jobs never share a key for create_pr, follow_up and analyze
  project_id: string;
  payload: Record<string, unknown>;
  status: job_status;
  attempts: number;
  not_before: string | null; // a retry waits until this time
  message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type heartbeat = { at: string; pid: number; workers: Record<string, number> };

const JOBS_DIR = "queue/jobs";
const HEARTBEAT_FILE = "queue/heartbeat.json";
const ONLINE_WITHIN_MS = 15_000;
const ID_BYTES = 4;
const DEDUPED: job_type[] = ["create_pr", "follow_up", "preview", "analyze", "code_check"];

export const jobs_path = () => path.join(get_data_dir(), JOBS_DIR);
export const job_file = (id: string) => `${JOBS_DIR}/${id}.json`;
export const is_active_job = (job: queue_job) => job.status === "queued" || job.status === "running";

export async function list_queue_jobs(): Promise<queue_job[]> {
  const names = await readdir(jobs_path()).catch(() => [] as string[]);
  const jobs = await Promise.all(names.filter((name) => name.endsWith(".json")).map((name) => read_json<queue_job | null>(`${JOBS_DIR}/${name}`, null).catch(() => null)));
  return jobs.filter((job): job is queue_job => job !== null).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export type enqueue_input = { type: job_type; project_id: string; key: string; payload?: Record<string, unknown> };

// Adds a job. A create_pr or analyze job that is already waiting or running for the same key is returned instead of a second one.
export async function enqueue_job(input: enqueue_input): Promise<{ job: queue_job; added: boolean }> {
  if (DEDUPED.includes(input.type)) {
    const existing = (await list_queue_jobs()).find((job) => job.type === input.type && job.key === input.key && is_active_job(job));
    if (existing) return { job: existing, added: false };
  }
  const now = new Date().toISOString();
  const job: queue_job = {
    id: `${Date.now().toString(36)}-${randomBytes(ID_BYTES).toString("hex")}`,
    type: input.type,
    key: input.key,
    project_id: input.project_id,
    payload: input.payload ?? {},
    status: "queued",
    attempts: 0,
    not_before: null,
    message: null,
    created_at: now,
    started_at: null,
    finished_at: null,
  };
  await write_json(job_file(job.id), job);
  return { job, added: true };
}

export const read_heartbeat = () => read_json<heartbeat | null>(HEARTBEAT_FILE, null).catch(() => null);
export const write_heartbeat = (beat: heartbeat) => write_json(HEARTBEAT_FILE, beat);

// The server writes a heartbeat every few seconds; the web app uses it to say whether jobs are being worked on.
export async function server_online(): Promise<boolean> {
  const beat = await read_heartbeat();
  return Boolean(beat && Date.now() - Date.parse(beat.at) < ONLINE_WITHIN_MS);
}
