import assert from "node:assert/strict";
import { test } from "node:test";
import { match_task } from "../../assistant_web/features/pr/pr_watcher.ts";
import { mentions_key, should_move, task_key } from "../../assistant_web/features/tasks/auto_status.ts";
import { pick_auto_pr_tasks } from "../../assistant_web/features/tasks/auto_pr.ts";
import { matches_date, local_day } from "../../assistant_web/features/tasks/task_filters.ts";
import { capture_before } from "../../assistant_web/features/tasks/task_history.ts";
import { compute_seen } from "../../assistant_web/features/tasks/task_seen.ts";
import { parse_auth_status } from "../../assistant_web/shared/claude_health.ts";
import { check_phone_token } from "../../assistant_web/shared/mobile_auth.ts";
import { parse_tunnel_url, phone_topic } from "../../assistant_web/shared/phone_link.ts";
import type { pr_job, task_item } from "../../assistant_web/shared/types.ts";

const task = (over: Partial<task_item> = {}): task_item => ({
  id: "plane:1", source: "plane", title: "Fix login", summary: "", priority: "medium", owner: "me", status: "todo", stage: null,
  due_at: null, completed_at: null, origin: "APP-12 · App", reason: "", url: null, updated_at: null, ...over,
});

test("date filters: today, yesterday, assigned, week, remaining", () => {
  const now = new Date(2026, 10, 9, 15, 0); // 9 Nov 2026, local
  const at = (days: number, hour = 10) => new Date(2026, 10, 9 + days, hour).toISOString();
  assert.equal(matches_date(task({ due_at: "2026-11-09" }), "today", now), true);
  assert.equal(matches_date(task({ assigned_at: at(0) }), "today", now), true);
  assert.equal(matches_date(task({ assigned_at: at(-1) }), "today", now), false);
  assert.equal(matches_date(task({ assigned_at: at(-1) }), "yesterday", now), true);
  assert.equal(matches_date(task({ assigned_at: at(-1) }), "assigned_yesterday", now), true);
  assert.equal(matches_date(task({ status: "done", completed_at: "2026-11-09" }), "today", now), true);
  assert.equal(matches_date(task({ status: "done", completed_at: "2026-11-09" }), "remaining", now), false);
  assert.equal(matches_date(task({ due_at: "2026-11-16" }), "week", now), true);
  assert.equal(matches_date(task({ due_at: "2026-11-17" }), "week", now), false);
  assert.equal(matches_date(task({ due_at: "2026-11-08" }), "week", now), false); // overdue is not "this week"
  assert.equal(matches_date(task({ status: "in_progress" }), "any", now), true);
  assert.equal(local_day(now), "2026-11-09");
});

test("auto progress only moves forward", () => {
  assert.equal(should_move("todo", "in_progress"), true);
  assert.equal(should_move("in_progress", "in_progress"), false);
  assert.equal(should_move("done", "in_progress"), false); // never reopens a finished task
  assert.equal(should_move("done", "blocked"), false);
  assert.equal(should_move("blocked", "in_progress"), false);
  assert.equal(should_move("blocked", "in_progress", true), true); // unless the block was just resolved
  assert.equal(should_move("todo", "done"), true);
  assert.equal(should_move("in_progress", "blocked"), true);
});

test("task keys are found in titles and branches without matching longer numbers", () => {
  assert.equal(task_key("APP-12 · App"), "APP-12");
  assert.equal(task_key("whatever"), null);
  assert.equal(mentions_key("fix(APP-12): login", "APP-12"), true);
  assert.equal(mentions_key("assistant/app-12-fix-login", "APP-12"), true);
  assert.equal(mentions_key("APP-123 other thing", "APP-12"), false);
  assert.equal(mentions_key("MYAPP-12", "APP-12"), false);
});

test("a pull request belongs to the Assistant's job first, then to the task key it mentions", () => {
  const tasks = [task(), task({ id: "plane:2", origin: "APP-13 · App" })];
  const jobs = { "plane:2": { task_id: "plane:2", pr_url: "https://github.com/o/r/pull/7" } as pr_job };
  assert.equal(match_task({ url: "https://github.com/o/r/pull/7", title: "no key", headRefName: "x" }, tasks, jobs)?.id, "plane:2");
  assert.equal(match_task({ url: "https://github.com/o/r/pull/8", title: "APP-12 login", headRefName: "x" }, tasks, jobs)?.id, "plane:1");
  assert.equal(match_task({ url: "https://github.com/o/r/pull/9", title: "unrelated", headRefName: "main2" }, tasks, jobs), null);
});

test("first sight of a source is a baseline; later new tasks and in-progress moves are stamped", () => {
  const empty = { baselined: {}, first_seen: {}, in_progress_seen: {} };
  const first = compute_seen(
    empty,
    "plane",
    [task({ created_at: "2026-10-01T00:00:00Z" }), task({ id: "plane:ip", status: "in_progress", updated_at: "2026-10-02T00:00:00Z" })],
    "2026-11-09T09:00:00Z",
  );
  assert.deepEqual(first.new_ids, []);
  assert.equal(first.store.first_seen["plane:1"], "2026-10-01T00:00:00Z");
  assert.equal(first.store.in_progress_seen?.["plane:ip"], "2026-10-02T00:00:00Z");
  const second = compute_seen(
    first.store,
    "plane",
    [
      task({ status: "in_progress" }), // moved from todo to in_progress after baseline
      task({ id: "plane:ip", status: "todo" }), // left in_progress -> cleared
      task({ id: "plane:2" }),
      task({ id: "plane:3", owner: "unassigned", status: "in_progress" }),
      task({ id: "plane:4", status: "done" }),
    ],
    "2026-11-09T10:00:00Z",
  );
  assert.deepEqual(second.new_ids, ["plane:2"]); // not mine yet, and already done: no announcement
  assert.equal(second.store.first_seen["plane:2"], "2026-11-09T10:00:00Z");
  assert.equal(second.store.first_seen["plane:1"], "2026-10-01T00:00:00Z"); // never rewritten
  assert.equal(second.store.in_progress_seen?.["plane:1"], "2026-11-09T10:00:00Z");
  assert.equal(second.store.in_progress_seen?.["plane:ip"], undefined);
  assert.equal(second.store.in_progress_seen?.["plane:3"], undefined);
});

test("auto PR picks only Plane tasks assigned to me and moved to In Progress after since", () => {
  const since = "2026-11-09T08:00:00Z";
  const tasks = [
    task({ id: "old_ip", status: "in_progress", in_progress_at: "2026-11-09T07:00:00Z" }), // before switch
    task({ id: "todo_new", status: "todo", assigned_at: "2026-11-09T10:00:00Z" }), // still todo: ignored
    task({ id: "slack_ip", source: "slack", status: "in_progress", in_progress_at: "2026-11-09T09:30:00Z" }), // non-Plane: ignored
    task({ id: "unassigned_ip", owner: "unassigned", status: "in_progress", in_progress_at: "2026-11-09T09:45:00Z" }), // not mine: ignored
    task({ id: "second", status: "in_progress", in_progress_at: "2026-11-09T10:00:00Z" }),
    task({ id: "first", status: "in_progress", in_progress_at: "2026-11-09T09:00:00Z" }),
    task({ id: "already", status: "in_progress", in_progress_at: "2026-11-09T08:30:00Z" }), // already has PR job
  ];
  assert.deepEqual(pick_auto_pr_tasks(tasks, since, new Set(["already"])).map((t) => t.id), ["first", "second"]);
  assert.deepEqual(pick_auto_pr_tasks(tasks, since, new Set(["already"]), 1).map((t) => t.id), ["first"]);
});

test("history keeps only what the change touched", () => {
  const current = { status: "todo" as const, state_id: "s1", due_at: "2026-11-10", completed_at: null };
  assert.deepEqual(capture_before(current, { status: "done" }), { status: "todo", completed_at: null, state_id: "s1" });
  assert.deepEqual(capture_before(current, { due_at: "2026-11-12" }), { due_at: "2026-11-10" });
});

test("claude auth status: signed in, signed out, garbage", () => {
  assert.equal(parse_auth_status('{"loggedIn":true,"email":"me@x.dev"}').status, "ok");
  const out = parse_auth_status('{"loggedIn":false}');
  assert.equal(out.status, "down");
  assert.equal(out.fix, "login");
  assert.equal(parse_auth_status("nope").fix, "retry");
});

test("phone token: off without a long secret, exact match only, locks out guessing", () => {
  const request = (token: string, ip = "1.1.1.1") => new Request("https://x/api/mobile/state", { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": ip } });
  const secret = "s".repeat(32);
  delete process.env.ASSISTANT_PHONE_TOKEN;
  assert.throws(() => check_phone_token(request(secret)), /not set up/);
  process.env.ASSISTANT_PHONE_TOKEN = "short";
  assert.throws(() => check_phone_token(request("short")), /not set up/);
  process.env.ASSISTANT_PHONE_TOKEN = secret;
  assert.doesNotThrow(() => check_phone_token(request(secret)));
  assert.throws(() => check_phone_token(request("x".repeat(32))), /wrong token/);
  for (let attempt = 0; attempt < 8; attempt++) assert.throws(() => check_phone_token(request("bad", "9.9.9.9")));
  assert.throws(() => check_phone_token(request(secret, "9.9.9.9")), /too many/); // even the right token waits out the lock
  assert.doesNotThrow(() => check_phone_token(request(secret, "2.2.2.2")));
});

test("phone link: the topic comes from the token, and the tunnel address is read from cloudflared output", () => {
  const topic = phone_topic("t".repeat(32));
  assert.match(topic, /^assistant-[0-9a-f]{32}$/);
  assert.equal(topic, phone_topic("t".repeat(32)));
  assert.notEqual(topic, phone_topic("u".repeat(32)));
  assert.equal(parse_tunnel_url("INF |  https://quiet-river-1234.trycloudflare.com  |"), "https://quiet-river-1234.trycloudflare.com");
  assert.equal(parse_tunnel_url("https://api.trycloudflare.com/tunnel"), "https://api.trycloudflare.com");
  assert.equal(parse_tunnel_url("nothing here"), null);
  console.log("topic for token ttt...:", topic);
});
