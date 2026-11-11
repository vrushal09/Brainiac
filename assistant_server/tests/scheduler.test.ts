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

test("15 pull requests in one repository run in parallel, at most 5 at once", () => {
  const jobs = Array.from({ length: 15 }, (_, index) => job("create_pr", "repo", `repo:k${index}`));
  assert.equal(pick_startable(jobs, idle(), limits, Date.now()).length, 5);
});

test("a follow-up waits for the pull request of the same task, not for other tasks", () => {
  const running = { per_lane: { heavy: 1, light: 0 }, locks: new Set(["pr:repo:a"]) };
  const picked = pick_startable([job("follow_up", "repo", "repo:a"), job("create_pr", "repo", "repo:b")], running, limits, Date.now());
  assert.deepEqual(picked.map((item) => item.key), ["repo:b"]);
});

test("with 15 repositories the heavy lane fills to 5 and the rest wait", () => {
  const jobs = Array.from({ length: 15 }, (_, index) => job("create_pr", `repo${index}`, `k${index}`));
  assert.equal(pick_startable(jobs, idle(), limits, Date.now()).length, 5);
});

test("running jobs count against the lane and keep their lock", () => {
  const running = { per_lane: { heavy: 4, light: 0 }, locks: new Set(["pr:1"]) };
  const picked = pick_startable([job("create_pr", "a", "1"), job("create_pr", "b", "2"), job("create_pr", "c", "3")], running, limits, Date.now());
  assert.deepEqual(picked.map((item) => item.key), ["2"]);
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

test("while Claude is paused, Claude jobs wait and Plane updates still run", () => {
  const jobs = [job("create_pr", "repo", "repo:p1"), job("analyze", "repo", "repo:plane"), job("code_check", "repo", "repo"), job("sync_to_provider", "repo", "repo:t1"), job("preview", "repo", "repo:p2")];
  const picked = pick_startable(jobs, idle(), limits, Date.now(), true);
  assert.deepEqual(picked.map((item) => item.type), ["sync_to_provider", "preview"]);
  assert.equal(pick_startable(jobs, idle(), limits, Date.now(), false).length, 5);
});
