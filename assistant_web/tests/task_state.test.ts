import assert from "node:assert/strict";
import { test } from "node:test";
import { needs_you_state, phase_of, progress_of, state_of } from "../shared/task_state.ts";

test("every task is one of the five plain states", () => {
  assert.equal(state_of("todo", null), "todo");
  assert.equal(state_of("in_progress", null), "working");
  assert.equal(state_of("todo", { status: "running" }), "working");
  assert.equal(state_of("todo", { status: "needs_input" }), "needs");
  assert.equal(state_of("todo", { status: "needs_input", waiting_for: "tests" }), "stuck");
  assert.equal(state_of("todo", { status: "failed" }), "stuck");
  assert.equal(state_of("blocked", null), "stuck");
  assert.equal(state_of("todo", { status: "done", pr_url: "https://x/pr/1", merged: false }), "ready");
  assert.equal(state_of("done", { status: "done", pr_url: "https://x/pr/1", merged: true }), "done");
});

test("the question, the ready work and the stuck work are what need you", () => {
  assert.deepEqual((["todo", "working", "needs", "ready", "stuck", "done"] as const).filter(needs_you_state), ["needs", "ready", "stuck"]);
});

test("progress follows the step Claude is on, in plain words", () => {
  assert.ok(progress_of({ status: "running", step: "testing" }) > progress_of({ status: "running", step: "coding" }));
  assert.equal(phase_of("working", { status: "running", step: "testing" }), "Checking it works");
  assert.equal(phase_of("stuck", { status: "needs_input", waiting_for: "tests" }), "A check failed");
});
