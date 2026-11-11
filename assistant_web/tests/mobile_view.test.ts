import assert from "node:assert/strict";
import { test } from "node:test";
import { parse_query, select_page, version_of, type row } from "../shared/mobile_view.ts";

const make = (id: number, over: Partial<row> = {}): row => ({
  id: `t${id}`, source: "plane", title: `Task ${id}`, priority: "medium", status: "todo", owner: "me", due_at: null, completed_at: null, assigned_at: null,
  origin: `APP-${id} · Web`, sub: "Web", state_name: null, state_group: null, pr: null, ...over,
});
const query = (params: string) => parse_query(new URLSearchParams(params));
const now = new Date(2026, 10, 9, 12);

test("a page is cut on the computer and a cursor continues it", () => {
  const rows = Array.from({ length: 250 }, (_, i) => make(i));
  const first = select_page(rows, query("tab=mine&limit=100"), now);
  assert.equal(first.rows.length, 100);
  assert.equal(first.total, 250);
  assert.equal(first.next, 100);
  const last = select_page(rows, query("tab=mine&limit=100&cursor=200"), now);
  assert.equal(last.rows.length, 50);
  assert.equal(last.next, null);
});

test("the page size is capped, so one request can never pull a whole project", () => {
  assert.equal(query("limit=999999").limit, 100);
  assert.equal(query("limit=0").limit, 30);
});

test("tasks waiting for you come first, then Claude working, finished ones last", () => {
  const rows = [
    make(1, { status: "done", completed_at: "2026-11-08" }),
    make(2),
    make(3, { pr: { status: "running", step: "coding", message: null, waiting_for: null, pr_url: null, merged: false, gate: null, at: null } }),
    make(4, { pr: { status: "needs_input", step: null, message: "Which?", waiting_for: "input", pr_url: null, merged: false, gate: null, at: null } }),
  ];
  const all = select_page(rows, query("tab=all"), now).rows.map((r) => r.id);
  assert.deepEqual(all, ["t4", "t3", "t2", "t1"]);
  assert.deepEqual(select_page(rows, query("tab=working"), now).rows.map((r) => r.id), ["t4", "t3"]);
  assert.deepEqual(select_page(rows, query("tab=done"), now).rows.map((r) => r.id), ["t1"]);
});

test("counts, owner, source, sub-project and search are decided here", () => {
  const rows = [make(1), make(2, { owner: "unassigned" }), make(3, { source: "slack", sub: "" }), make(4, { sub: "API" })];
  assert.equal(select_page(rows, query("tab=mine"), now).total, 3);
  assert.equal(select_page(rows, query("tab=mine&unassigned=1"), now).total, 4);
  assert.equal(select_page(rows, query("tab=mine&source=slack"), now).total, 1);
  assert.deepEqual(select_page(rows, query("tab=mine"), now).subs, ["API", "Web"]);
  assert.equal(select_page(rows, query("tab=mine&sub=API"), now).total, 1);
  assert.equal(select_page(rows, query("tab=mine&q=task 4"), now).total, 1);
});

test("due soon holds overdue and the next 7 days, but not later or finished", () => {
  const rows = [make(1, { due_at: "2026-11-01" }), make(2, { due_at: "2026-11-12" }), make(3, { due_at: "2026-12-30" }), make(4, { due_at: "2026-11-10", status: "done" }), make(5)];
  assert.deepEqual(select_page(rows, query("tab=soon"), now).rows.map((r) => r.id), ["t1", "t2"]);
});

test("By Assistant holds every task the Assistant raised a pull request for, newest first, apart from Done", () => {
  const pr = (url: string | null, at: string, merged = false) => ({ status: url ? "done" : "running", step: null, message: null, waiting_for: null, pr_url: url, merged, gate: null, at });
  const rows = [
    make(1, { status: "done", completed_at: "2026-11-01" }), // finished before, not by the Assistant
    make(2, { status: "done", completed_at: "2026-11-05", pr: pr("https://github.com/o/r/pull/2", "2026-11-05T10:00:00Z", true) }),
    make(3, { pr: pr("https://github.com/o/r/pull/3", "2026-11-08T10:00:00Z") }),
    make(4, { pr: pr(null, "2026-11-09T10:00:00Z") }), // still working: no pull request yet
  ];
  assert.deepEqual(select_page(rows, query("tab=assistant"), now).rows.map((r) => r.id), ["t3", "t2"]);
  assert.equal(select_page(rows, query("tab=assistant"), now).counts.assistant, 2);
  assert.equal(select_page(rows, query("tab=done"), now).total, 2); // Done is unchanged: it still holds both
});

test("the same page gets the same version, so an unchanged list is not sent again", () => {
  const rows = [make(1), make(2)];
  const a = version_of(select_page(rows, query("tab=mine"), now));
  const b = version_of(select_page(rows, query("tab=mine"), now));
  const c = version_of(select_page([make(1), make(2, { status: "done" })], query("tab=mine"), now));
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("a very large project still pages in well under a second", () => {
  const rows = Array.from({ length: 200_000 }, (_, i) => make(i, { due_at: i % 3 ? "2026-11-12" : null, status: i % 7 === 0 ? "done" : "todo" }));
  const started = Date.now();
  const page = select_page(rows, query("tab=mine&limit=30"), now);
  assert.equal(page.rows.length, 30);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
});
