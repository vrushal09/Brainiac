import assert from "node:assert/strict";
import { test } from "node:test";
import { as_day, as_priority, as_safe_url, as_status, as_title } from "../features/tasks/task_parse.ts";

test("as_priority falls back to medium for unknown values", () => {
  assert.equal(as_priority("high"), "high");
  assert.equal(as_priority("urgent!!"), "medium");
  assert.equal(as_priority(undefined), "medium");
});

test("as_status keeps the four statuses and maps old or unknown values", () => {
  assert.equal(as_status("in_progress"), "in_progress");
  assert.equal(as_status("done"), "done");
  assert.equal(as_status("open"), "todo");
  assert.equal(as_status("whatever"), "todo");
});

test("as_day accepts real calendar days only", () => {
  assert.equal(as_day("2026-11-05"), "2026-11-05");
  assert.equal(as_day("2026-02-31"), null);
  assert.equal(as_day("next week"), null);
  assert.equal(as_day(null), null);
});

test("as_safe_url keeps https links and drops everything else", () => {
  assert.equal(as_safe_url("https://acme.slack.com/archives/C1/p1"), "https://acme.slack.com/archives/C1/p1");
  assert.equal(as_safe_url("javascript:alert(1)"), null);
  assert.equal(as_safe_url("http://insecure.example"), null);
  assert.equal(as_safe_url(42), null);
});

test("as_title trims and caps length", () => {
  assert.equal(as_title("  fix login  "), "fix login");
  assert.equal(as_title("x".repeat(500)).length, 140);
});
