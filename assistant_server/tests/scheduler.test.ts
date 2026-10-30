import assert from "node:assert/strict";
import { test } from "node:test";
import type { queue_job } from "../../assistant_web/features/queue/job_queue.ts";
import { pick_startable } from "../src/scheduler.ts";

const limits = { heavy: 5, light: 4 };
const idle = () => ({ per_lane: { heavy: 0, light: 0 }, locks: new Set<string>() });

let counter = 0;
const job = (type: queue_job["type"], project_id: string, key: string, extra: Partial<queue_job> = {}): queue_job => ({
  id: `j${counter++}`, type, key, project_id, payload: {}, status: "queued", attempts: 0, not_before: null, message: null,
  created_at: new Date(1_000 + counter).toISOString(), started_at: null, finished_at: null, ...extra,
});

test("15 pull requests over 3 repositories: one per repository at a time, at most 5 in total", () => {
  const jobs = Array.from({ length: 15 }, (_, index) => job("create_pr", `repo${index % 3}`, `k${index}`));
  const first = pick_startable(jobs, idle(), limits, Date.now());
  assert.equal(first.length, 3);
  assert.deepEqual(new Set(first.map((item) => item.project_id)).size, 3);
});

test("with 15 repositories the heavy lane fills to 5 and the rest wait", () => {
  const jobs = Array.from({ length: 15 }, (_, index) => job("create_pr", `repo${index}`, `k${index}`));
  assert.equal(pick_startable(jobs, idle(), limits, Date.now()).length, 5);
});

test("running jobs count against the lane and keep their lock", () => {
  const running = { per_lane: { heavy: 4, light: 0 }, locks: new Set(["repo:a"]) };
  const picked = pick_startable([job("create_pr", "a", "1"), job("create_pr", "b", "2"), job("create_pr", "c", "3")], running, limits, Date.now());
  assert.deepEqual(picked.map((item) => item.project_id), ["b"]);
});

test("light jobs are not held up by a full heavy lane, but one task keeps its order", () => {
  const running = { per_lane: { heavy: 5, light: 0 }, locks: new Set<string>() };
  const picked = pick_startable([job("sync_to_provider", "p", "p:plane:1"), job("sync_to_provider", "p", "p:plane:1"), job("sync_to_provider", "p", "p:plane:2")], running, limits, Date.now());
  assert.equal(picked.length, 2);
});

test("a retry waits for its time", () => {
  const later = new Date(Date.now() + 60_000).toISOString();
  assert.equal(pick_startable([job("analyze", "p", "p:plane", { not_before: later })], idle(), limits, Date.now()).length, 0);
});
