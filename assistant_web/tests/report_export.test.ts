import assert from "node:assert/strict";
import { test } from "node:test";
import { headline, to_html, to_markdown, to_slack_text, type export_report } from "../features/pr/report_export.ts";

const report = (over: Partial<export_report> = {}): export_report => ({
  task: { title: "Fix <login> & more", summary: "Users cannot log in.", origin: "APP-1 · Web", url: "https://plane.example/APP-1", status: "done" },
  assigned: { to: "Vrushal", at: "2026-11-09T10:00:00Z", why: "Assigned to you in Plane" },
  timeline: { started_at: "2026-11-09T10:05:00Z", raised_at: "2026-11-09T11:00:00Z", merged_at: null },
  pr: { url: "https://github.com/o/r/pull/7", branch: "assistant/fix", merged: false },
  solution: "Changed the session check.",
  remaining: "",
  files: ["src/login.ts", "tests/login.test.ts"],
  rounds: 2,
  tests: [{ name: "assistant_web", status: "passed", summary: "14 passed" }],
  stats: { created: 6, passed: 14, failed: 0, skipped: 1, counted: true, suites_passed: 1, suites_failed: 0, created_files: ["tests/login.test.ts"] },
  ...over,
});

test("the headline says where the work stands and what the tests found", () => {
  assert.equal(headline(report()), "Pull request ready. 6 new tests (detected); 14 passed, 0 failed, 1 skipped.");
  assert.equal(headline(report({ stats: null })), "Pull request ready. Test numbers were not recorded.");
  assert.match(headline(report({ stats: { created: 1, passed: 0, failed: 0, skipped: 0, counted: false, suites_passed: 2, suites_failed: 1, created_files: [] } })), /1 new test \(detected\); 2 passing and 1 failing test suites/);
});

test("the markdown has every section, and says plainly when nothing is recorded", () => {
  const text = to_markdown(report());
  for (const part of ["# Fix <login> & more", "## The issue", "## Assigned to", "## Timeline", "## How it was solved", "## What is remaining", "## Tests", "## Files changed (2)"]) assert.ok(text.includes(part), part);
  assert.ok(text.includes("reworked 1 time"));
  assert.ok(text.includes("Nothing. Claude reported nothing left to do."));
  assert.ok(to_markdown(report({ remaining: null })).includes("Not recorded for this pull request."));
});

test("the html page escapes everything, so a report can never run a script", () => {
  const html = to_html(report({ solution: "<script>alert(1)</script>" }));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("Fix &lt;login&gt; &amp; more"));
});

test("the Slack message is short and carries the link and the remaining work", () => {
  const text = to_slack_text(report({ remaining: "Run the migration by hand." }));
  assert.ok(text.includes("<https://github.com/o/r/pull/7|Open the pull request>"));
  assert.ok(text.includes("*Remaining:* Run the migration by hand."));
  assert.ok(text.length < 3500);
});
