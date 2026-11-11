import assert from "node:assert/strict";
import { test } from "node:test";
import { as_merge_method, number_of, order_prs, shape_pr, summarize_checks, type gh_pr } from "../features/pr/repo_pr_shape.ts";

const pr = (over: Partial<gh_pr> = {}): gh_pr => ({ number: 1, title: "T", state: "OPEN", isDraft: false, headRefName: "feat/x", baseRefName: "main", author: { login: "yash" }, url: "https://github.com/o/r/pull/1", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", ...over });

test("checks: failing beats pending beats passing, and no checks is not passing", () => {
  assert.equal(summarize_checks([]), "none");
  assert.equal(summarize_checks(null), "none");
  assert.equal(summarize_checks([{ status: "COMPLETED", conclusion: "SUCCESS" }]), "passing");
  assert.equal(summarize_checks([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "IN_PROGRESS", conclusion: "" }]), "pending");
  assert.equal(summarize_checks([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }]), "failing");
  assert.equal(summarize_checks([{ state: "ERROR" }]), "failing");
  assert.equal(summarize_checks([{ state: "PENDING" }]), "pending");
});

test("a pull request is shaped with its branch, author, state and whether the Assistant raised it", () => {
  const row = shape_pr(pr({ isDraft: true, mergeable: "MERGEABLE", additions: 5, deletions: 2, changedFiles: 3 }), "plane:1");
  assert.equal(row.state, "draft");
  assert.equal(row.branch, "feat/x");
  assert.equal(row.author, "yash");
  assert.equal(row.mergeable, "yes");
  assert.equal(row.mine, true);
  assert.equal(shape_pr(pr({ state: "MERGED", mergedAt: "2026-11-03T00:00:00Z" })).state, "merged");
  assert.equal(shape_pr(pr({ state: "CLOSED" })).state, "closed");
  assert.equal(shape_pr(pr({ mergeable: "CONFLICTING" })).mergeable, "no");
  assert.equal(shape_pr(pr({ author: null })).author, "unknown");
  assert.equal(shape_pr(pr()).mine, false);
});

test("open pull requests come first, then drafts, then finished ones, each newest first", () => {
  const rows = [
    shape_pr(pr({ number: 1, state: "MERGED", updatedAt: "2026-11-09T00:00:00Z" })),
    shape_pr(pr({ number: 2, isDraft: true, updatedAt: "2026-11-05T00:00:00Z" })),
    shape_pr(pr({ number: 3, updatedAt: "2026-11-01T00:00:00Z" })),
    shape_pr(pr({ number: 4, updatedAt: "2026-11-04T00:00:00Z" })),
  ];
  assert.deepEqual(order_prs(rows).map((row) => row.number), [4, 3, 2, 1]);
});

test("the pull request number is read from its address, and merge methods are limited to the three GitHub has", () => {
  assert.equal(number_of("https://github.com/o/r/pull/18"), 18);
  assert.equal(number_of("https://github.com/o/r/pull/18/files"), 18);
  assert.equal(number_of("https://github.com/o/r/issues/18"), null);
  assert.equal(number_of(null), null);
  assert.equal(as_merge_method("squash"), "squash");
  assert.equal(as_merge_method("rebase"), "rebase");
  assert.equal(as_merge_method("rm -rf"), "merge");
});
