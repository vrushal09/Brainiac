import { rm } from "node:fs/promises";
import path from "node:path";
import { get_data_dir } from "@/shared/data_store";
import { update_job } from "@/features/pr/pr_jobs";
import { list_projects } from "@/features/projects/project_store";
import { enqueue_job, list_queue_jobs, read_heartbeat, write_heartbeat, type queue_job } from "@/features/queue/job_queue";
import { watch_project } from "@/features/pr/pr_watcher";
import { check_claude } from "@/shared/claude_health";
import { as_unavailable, read_pause, start_pause } from "@/shared/claude_pause";
import { requeue_left_out, watch_pause, WAITING_MESSAGE } from "../../assistant_server/src/claude_wait.ts";
import { can_retry, HANDLERS, is_temporary, retry_delay_ms } from "../../assistant_server/src/handlers.ts";
import { prune_jobs, update_queue_job } from "../../assistant_server/src/job_store.ts";
import { close_preview_tunnels, sync_preview_tunnels } from "../../assistant_server/src/preview_tunnels.ts";
import { lane_of, lock_of, pick_startable, type lane_limits, type running_state } from "../../assistant_server/src/scheduler.ts";
import { start_tunnel } from "../../assistant_server/src/tunnel.ts";
import { log } from "./log_bus.ts";

const TICK_MS = 1_000;
const HEARTBEAT_MS = 5_000;
const PRUNE_MS = 3_600_000;
const PAUSE_CHECK_MS = 30_000;
const HEARTBEAT_FILE = "queue/heartbeat.json";

const minutes = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return (Number.isFinite(value) && value > 0 ? value : fallback) * 60_000;
};

const count_from_env = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

const is_alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export type worker_handle = {
  get_workers: () => { heavy: number; light: number; limits: lane_limits; active_jobs: number };
  trigger_plane_sync: () => Promise<void>;
  stop: () => Promise<void>;
};

export async function start_worker(): Promise<worker_handle> {
  const limits: lane_limits = {
    heavy: count_from_env("ASSISTANT_WORKERS", 5),
    light: count_from_env("ASSISTANT_SYNC_WORKERS", 4),
  };
  const running: running_state = { per_lane: { heavy: 0, light: 0 }, locks: new Set() };
  const claimed = new Set<string>();
  const timers: ReturnType<typeof setInterval>[] = [];
  const timeouts: ReturnType<typeof setTimeout>[] = [];
  let stopping = false;
  let ticking = false;

  const beat = await read_heartbeat();
  if (beat && beat.pid !== process.pid && Date.now() - Date.parse(beat.at) < 15_000 && is_alive(beat.pid)) {
    await log(`Notice: another worker pid ${beat.pid} was seen recently; taking over as Assistant Build worker.`);
  }

  async function recover(): Promise<void> {
    for (const job of await list_queue_jobs()) {
      if (job.status !== "running") continue;
      if (job.type === "create_pr") {
        const task_id = String(job.payload.task_id);
        await update_job(job.project_id, task_id, { status: "failed", message: "Interrupted: Assistant Build restarted while this was running.", finished_at: new Date().toISOString() });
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

  const write_beat = () => write_heartbeat({ at: new Date().toISOString(), pid: process.pid, workers: { ...running.per_lane } }).catch(() => undefined);

  async function guarded(name: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      await log(`${name} failed: ${(error as Error).message}`);
    }
  }

  const CLAUDE_OK_MS = minutes("ASSISTANT_CLAUDE_CHECK_MINUTES", 5);
  const CLAUDE_DOWN_MS = 30_000;
  const WATCH_MS = minutes("ASSISTANT_PR_WATCH_MINUTES", 2);
  const PLANE_REFRESH_MS = minutes("ASSISTANT_PLANE_POLL_MINUTES", 1);

  async function claude_loop(): Promise<void> {
    if (stopping) return;
    let next = CLAUDE_OK_MS;
    await guarded("claude check", async () => {
      const state = await check_claude();
      next = state.status === "ok" ? CLAUDE_OK_MS : CLAUDE_DOWN_MS;
    });
    if (!stopping) {
      const t = setTimeout(() => void claude_loop(), next);
      t.unref();
      timeouts.push(t);
    }
  }

  async function watch_prs(): Promise<void> {
    await guarded("pr watch", async () => {
      for (const item of await list_projects()) {
        await watch_project(item).catch((error) => log(`pr watch ${item.name}: ${(error as Error).message}`));
      }
    });
  }

  async function refresh_plane(): Promise<void> {
    await guarded("plane refresh", async () => {
      for (const item of await list_projects()) {
        if (!item.setup_done || !item.plane) continue;
        await enqueue_job({ type: "analyze", project_id: item.id, key: `${item.id}:plane`, payload: { source: "plane" } });
      }
    });
  }

  await recover();
  await prune_jobs();
  await requeue_left_out().catch((error) => log(`could not re-queue jobs left by a Claude limit: ${(error as Error).message}`));
  await write_beat();
  await log(`Assistant Build worker started: ${limits.heavy} heavy and ${limits.light} light workers, data in ${get_data_dir()}`);

  timers.push(setInterval(() => void tick(), TICK_MS));
  timers.push(setInterval(() => void write_beat(), HEARTBEAT_MS));
  timers.push(setInterval(() => void prune_jobs().catch(() => undefined), PRUNE_MS));
  timers.push(setInterval(() => void watch_pause().then((resumed) => (resumed ? tick() : undefined)).catch((error) => log(`Claude wait check failed: ${(error as Error).message}`)), PAUSE_CHECK_MS));
  timers.push(setInterval(() => void guarded("preview tunnels", sync_preview_tunnels), 5_000));
  timers.push(setInterval(() => void watch_prs(), WATCH_MS));
  timers.push(setInterval(() => void refresh_plane(), PLANE_REFRESH_MS));

  start_tunnel();
  void claude_loop();
  timeouts.push(setTimeout(() => void watch_prs(), 20_000));
  timeouts.push(setTimeout(() => void refresh_plane(), 10_000));
  void tick();

  return {
    get_workers: () => ({
      heavy: running.per_lane.heavy,
      light: running.per_lane.light,
      limits,
      active_jobs: claimed.size,
    }),
    trigger_plane_sync: async () => {
      await refresh_plane();
      await tick();
    },
    stop: async () => {
      if (stopping) return;
      stopping = true;
      for (const timer of timers) clearInterval(timer);
      for (const timeout of timeouts) clearTimeout(timeout);
      close_preview_tunnels();
      await rm(path.join(get_data_dir(), HEARTBEAT_FILE), { force: true }).catch(() => undefined);
      await log("Assistant Build worker stopped.");
    },
  };
}
