import assert from "node:assert/strict";
import { test } from "node:test";
import { consume_state, create_state } from "../features/oauth/oauth_state.ts";

test("a state is valid once and remembers what started it", () => {
  const state = create_state("project_1", "slack");
  assert.deepEqual(
    { project_id: consume_state(state)?.project_id },
    { project_id: "project_1" },
  );
  assert.equal(consume_state(state), null);
});

test("an unknown or forged state is rejected", () => {
  assert.equal(consume_state("not-a-real-state"), null);
  assert.equal(consume_state(""), null);
});
