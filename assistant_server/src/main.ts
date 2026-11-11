import { rm } from "node:fs/promises";
import path from "node:path";
import { get_data_dir } from "@/shared/data_store";
import { update_job } from "@/features/pr/pr_jobs";
import { list_queue_jobs, read_heartbeat, write_heartbeat, type queue_job } from "@/features/queue/job_queue";
import { start_automation } from "./automation.ts";
import { as_unavailable, read_pause, start_pause } from "@/shared/claude_pause";
import { requeue_left_out, watch_pause, WAITING_MESSAGE } from "./claude_wait.ts";
import { can_retry, HANDLERS, is_temporary, retry_delay_ms } from "./handlers.ts";
import { prune_jobs, update_queue_job } from "./job_store.ts";
import { log } from "./log.ts";
import { lane_of, lock_of, pick_startable, type lane_limits, type running_state } from "./scheduler.ts";

const TICK_MS = 1_000;
const HEARTBEAT_MS = 5_000;
const PRUNE_MS = 3_600_000;
const PAUSE_CHECK_MS = 30_000;
const HEARTBEAT_FILE = "queue/heartbeat.json";

const count_from_env = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

// 5 heavy jobs (pull requests and analyses, each a Claude run) and 4 light ones (updates sent to Plane) at once.
const limits: lane_limits = { heavy: count_from_env("ASSISTANT_WORKERS", 5), light: count_from_env("ASSISTANT_SYNC_WORKERS", 4) };
const running: running_state = { per_lane: { heavy: 0, light: 0 }, locks: new Set() };
const claimed = new Set<string>(); // started here, but the job file may not say "running" yet
let stopping = false;
let ticking = false;

const is_alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function ensure_single_instance(): Promise<void> {
  const beat = await read_heartbeat();
  if (beat && beat.pid !== process.pid && Date.now() - Date.parse(beat.at) < 15_000 && is_alive(beat.pid)) {
    console.log(`Assistant server is already running (pid ${beat.pid}).`);
    process.exit(0);
  }
}

// After a crash or restart: a pull request that was running may already have pushed a branch, so it is reported as
// interrupted rather than run twice. Everything else is safe to run again.
async function recover(): Promise<void> {
  for (const job of await list_queue_jobs()) {
    if (job.status !== "running") continue;
    if (job.type === "create_pr") {
      const task_id = String(job.payload.task_id);
      await update_job(job.project_id, task_id, { status: "failed", message: "Interrupted: the server restarted while this was running.", finished_at: new Date().toISOString() });
      await update_queue_job(job.id, { status: "failed", message: "Interrupted by a restart.", finished_at: new Date().toISOString() });
    } else if (job.type === "follow_up") {
      await update_job(job.project_id, String(job.payload.task_id), { status: "done", step: null, waiting_for: null, message: null });
      await update_queue_job(job.id, { status: "failed", message: "Interrupted by a restart.", finished_at: new Date().toISOString() });
    } else {
      await update_queue_job(job.id, { status: "queued", message: null });
    }
    await log(`recovered ${job.type} ${job.id}`);
  }
}

async function run_job(job: queue_job): Promise<void> {
  const attempts = job.attempts + 1;
  await update_queue_job(job.id, { status: "running", attempts, started_at: new Date().toISOString(), not_before: null });
  await log(`start ${job.type} ${job.key} (attempt ${attempts})`);
  try {
    await HANDLERS[job.type](job);
    await update_queue_job(job.id, { status: "done", message: null, finished_at: new Date().toISOString() });
    await log(`done ${job.type} ${job.key}`);
  } catch (error) {
    const message = (error as Error).message || "unknown error";
    const unavailable = as_unavailable(error);
    if (unavailable) {
      // Claude hit its limit or is signed out: not this job's fault, so it waits without using up a try.
      await start_pause(unavailable).catch(() => undefined);
      await update_queue_job(job.id, { status: "queued", attempts: job.attempts, message: WAITING_MESSAGE, not_before: null, started_at: null });
      await log(`waiting for Claude ${job.type} ${job.key}: ${unavailable.message}`);
    } else if (is_temporary(error) && can_retry(attempts)) {
      const not_before = new Date(Date.now() + retry_delay_ms(attempts)).toISOString();
      await update_queue_job(job.id, { status: "queued", message: `Will try again: ${message}`, not_before });
      await log(`retry ${job.type} ${job.key}: ${message}`);
    } else {
      await update_queue_job(job.id, { status: "failed", message, finished_at: new Date().toISOString() });
      await log(`failed ${job.type} ${job.key}: ${message}`);
    }
  }
}

function launch(job: queue_job): void {
  const lane = lane_of(job);
  const lock = lock_of(job);
  running.per_lane[lane]++;
  running.locks.add(lock);
  claimed.add(job.id);
  void run_job(job)
    .catch((error) => log(`job ${job.id} crashed: ${(error as Error).message}`))
    .finally(() => {
      running.per_lane[lane]--;
      running.locks.delete(lock);
      claimed.delete(job.id);
      void tick();
    });
}

async function tick(): Promise<void> {
  if (stopping || ticking) return;
  ticking = true;
  try {
    const queued = (await list_queue_jobs()).filter((job) => job.status === "queued" && !claimed.has(job.id));
    const paused = Boolean(await read_pause());
    for (const job of pick_startable(queued, running, limits, Date.now(), paused)) launch(job);
  } catch (error) {
    await log(`scheduler error: ${(error as Error).message}`);
  } finally {
    ticking = false;
  }
}

const beat = () => write_heartbeat({ at: new Date().toISOString(), pid: process.pid, workers: { ...running.per_lane } }).catch(() => undefined);

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  await log(`stopping (${signal})`);
  await rm(path.join(get_data_dir(), HEARTBEAT_FILE), { force: true });
  process.exit(0);
}

await ensure_single_instance();
await recover();
await prune_jobs();
await requeue_left_out().catch((error) => log(`could not re-queue jobs left by a Claude limit: ${(error as Error).message}`));
await beat();
await log(`Assistant server started: ${limits.heavy} heavy and ${limits.light} light workers, data in ${get_data_dir()}`);

setInterval(() => void tick(), TICK_MS);
setInterval(() => void beat(), HEARTBEAT_MS);
setInterval(() => void prune_jobs().catch(() => undefined), PRUNE_MS);
setInterval(() => void watch_pause().then((resumed) => (resumed ? tick() : undefined)).catch((error) => log(`Claude wait check failed: ${(error as Error).message}`)), PAUSE_CHECK_MS);
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
start_automation();
void tick();
