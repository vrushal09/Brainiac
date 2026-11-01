import type { job_type, queue_job } from "@/features/queue/job_queue";

// Two lanes, so quick updates to Plane never wait behind a long pull request or analysis.
export type lane = "heavy" | "light";
export type lane_limits = Record<lane, number>;

const LANE_OF: Record<job_type, lane> = { create_pr: "heavy", follow_up: "heavy", preview: "heavy", analyze: "heavy", sync_to_provider: "light" };

export const lane_of = (job: queue_job): lane => LANE_OF[job.type];

// Jobs with the same lock never run together: one task has one pull request, follow-up or preview build at a time, one source one
// refresh, and one task keeps its edits in the order they were made. Different tasks of the same repository run side by
// side, each in its own worktree and branch.
export function lock_of(job: queue_job): string {
  if (job.type === "create_pr" || job.type === "follow_up" || job.type === "preview") return `pr:${job.key}`;
  if (job.type === "analyze") return `analyze:${job.key}`;
  return `task:${job.key}`;
}

export type running_state = { per_lane: Record<lane, number>; locks: Set<string> };

// The queued jobs that may start right now, oldest first, within each lane's limit and without breaking a lock.
export function pick_startable(queued: queue_job[], running: running_state, limits: lane_limits, now: number): queue_job[] {
  const used = { ...running.per_lane };
  const locks = new Set(running.locks);
  const chosen: queue_job[] = [];
  for (const job of queued) {
    if (job.status !== "queued") continue;
    if (job.not_before && Date.parse(job.not_before) > now) continue;
    const lane = lane_of(job);
    const lock = lock_of(job);
    if (used[lane] >= limits[lane] || locks.has(lock)) continue;
    used[lane]++;
    locks.add(lock);
    chosen.push(job);
  }
  return chosen;
}
