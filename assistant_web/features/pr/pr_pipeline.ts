import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BRANCH_SLUG_MAX, COMMIT_TITLE_MAX, INBOX_POLL_MS, PR_BRANCH_PREFIX, SESSION_WAIT_MS, TEST_FIX_ROUNDS } from "@/config/constants";
import { add_message, read_chat, return_to_inbox, start_chat, take_inbox } from "@/features/chat/chat_store";
import { as_unavailable } from "@/shared/claude_pause";
import { as_safe_url, as_text } from "@/features/tasks/task_parse";
import { start_claude_session, type claude_session, type session_event } from "@/shared/claude_session";
import { get_data_dir } from "@/shared/data_store";
import { load_project_secret_values, materialize_secret_files } from "@/features/projects/project_secrets";
import { emit_event } from "@/shared/events";
import { auto_move } from "@/features/tasks/auto_status";
import type { chat_action, chat_kind, pr_job, pr_report, pr_test_stats, pr_step, pr_wait, project, task_item, test_report } from "@/shared/types";
import { gh, git, one_at_a_time } from "./command_runner";
import { read_jobs, update_job } from "./pr_jobs";
import { build_agent_prompt, build_fix_prompt, build_follow_up_prompt, STATUS_MARKER } from "./pr_prompts";
import { describe_report, run_all_tests, tests_failed } from "./test_runner";
import { count_new_tests } from "./test_stats";

type workspace = { base: string; branch: string; worktree: string };
type agent_state = "done" | "needs_input" | "blocked";
type agent_status = { state: agent_state; summary: string; text: string; remaining: string };

// Files that must never be committed by an automated change, even if the model wrote them.
const SENSITIVE_PATH = /(^|\/)\.env|\.pem$|\.key$|(^|\/)secrets?\//i;
const STATUS_LINE = new RegExp(`^\\s*${STATUS_MARKER}\\s*(\\{.*\\})\\s*$`, "m");
const STOPPED = "Stopped by you.";

// Besides its own copy of the repository, Claude can work in your own project folder and your user folder.
const pc_folders = (item: project) => [item.folder_path, os.homedir()];

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, BRANCH_SLUG_MAX);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function check_repo(repo: string): Promise<void> {
  await git(repo, "rev-parse", "--is-inside-work-tree").catch(() => {
    throw new Error("The project folder is not a git repository.");
  });
  await git(repo, "remote", "get-url", "origin").catch(() => {
    throw new Error("The repository has no 'origin' remote to push to.");
  });
  await gh(repo, "auth", "status").catch(() => {
    throw new Error("GitHub CLI is not installed or not signed in. Run: gh auth login");
  });
}

async function find_base(repo: string, preferred_branch?: string): Promise<string> {
  if (preferred_branch) {
    const candidate = `origin/${preferred_branch}`;
    if (await git(repo, "rev-parse", "--verify", candidate).catch(() => "")) return candidate;
  }
  const from_head = await git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "");
  if (from_head) return from_head;
  for (const guess of ["origin/main", "origin/master"]) {
    if (await git(repo, "rev-parse", "--verify", guess).catch(() => "")) return guess;
  }
  throw new Error("Could not find the default branch on origin.");
}

// A separate worktree on a new branch: your own working folder and branch are never touched.
async function create_workspace(repo: string, task: task_item, job_id: string, preferred_branch?: string): Promise<workspace> {
  if (preferred_branch) await git(repo, "fetch", "origin", preferred_branch).catch(() => undefined);
  const base = await find_base(repo, preferred_branch);
  await git(repo, "fetch", "origin", base.replace(/^origin\//, ""));
  const branch = `${PR_BRANCH_PREFIX}${slugify(task.title) || "task"}-${job_id}`;
  const worktree = path.join(get_data_dir(), "worktrees", job_id);
  await git(repo, "worktree", "add", "-b", branch, worktree, base);
  return { base, branch, worktree };
}

// Claude ends each reply with a status line. Without one, a reply ending in a question is treated as a question.
export function parse_status(text: string): agent_status {
  const match = STATUS_LINE.exec(text);
  const body = text.replace(STATUS_LINE, "").trim();
  if (match) {
    try {
      const parsed = JSON.parse(match[1]) as { state?: string; summary?: string; remaining?: string };
      const state: agent_state = parsed.state === "needs_input" || parsed.state === "blocked" ? parsed.state : "done";
      return { state, summary: as_text(parsed.summary, 300), text: body, remaining: as_text(parsed.remaining, 600) };
    } catch {
      // fall through to the guess below
    }
  }
  return { state: /\?\s*$/.test(body) ? "needs_input" : "done", summary: "", text: body, remaining: "" };
}

// Everything you write or click in the chat arrives here. The server reads it every second while it works or waits.
class inbox {
  texts: string[] = [];
  actions: chat_action[] = [];
  private project_id: string;
  private task_id: string;
  constructor(project_id: string, task_id: string) {
    this.project_id = project_id;
    this.task_id = task_id;
  }
  async poll(): Promise<void> {
    const got = await take_inbox(this.project_id, this.task_id).catch(() => ({ texts: [] as string[], actions: [] as chat_action[] }));
    this.texts.push(...got.texts);
    this.actions.push(...got.actions);
  }
  stopped = () => this.actions.includes("stop");
  take_texts(): string[] {
    return this.texts.splice(0);
  }
}

// The parts of a run that talk to you: progress, chat lines, waiting for answers, and the back and forth with Claude.
function open_run(item: project, task: task_item) {
  const move =(step: pr_step, message?: string) => update_job(item.id, task.id, { step, status: "running", waiting_for: null, ...(message ? { message } : {}) });
  const input = new inbox(item.id, task.id);
  const link = `/projects/${item.id}`;
  let chain: Promise<unknown> = Promise.resolve(); // chat lines are written in the order they happened
  const say = (kind: chat_kind, text: string) => {
    chain = chain.then(() => add_message(item.id, task.id, "assistant", kind, text)).catch(() => undefined);
  };

  // Pauses the job until you answer or click.
  const wait_for_user = async (why: pr_wait, message: string) => {
    await update_job(item.id, task.id, { status: "needs_input", waiting_for: why, message: message.slice(0, 1500) });
    const kind = why === "blocked" ? "blocked" : "needs_input";
    emit_event({ kind, title: why === "blocked" ? "Task blocked" : why === "tests" ? "Tests failing" : "Needs your input", body: `${task.title}: ${message}`, project_id: item.id, task_id: task.id });
    if (why === "blocked") await auto_move(item.id, task.id, "blocked", "Claude is blocked");
    const deadline = Date.now() + SESSION_WAIT_MS;
    for (;;) {
      await input.poll();
      if (input.stopped()) throw new Error(STOPPED);
      if (input.texts.length || (why === "tests" && input.actions.includes("open_anyway"))) break;
      if (Date.now() > deadline) throw new Error("Nobody answered for 24 hours, so the task was stopped.");
      await sleep(INBOX_POLL_MS);
    }
    await update_job(item.id, task.id, { status: "running", waiting_for: null });
    if (why === "blocked") await auto_move(item.id, task.id, "in_progress", "Unblocked, work continues", true);
  };

  // Waits for Claude to finish a turn, while still watching for the Stop button.
  const turn = async (active: claude_session) => {
    const watcher = setInterval(() => {
      void input.poll().then(() => {
        if (input.stopped()) active.kill();
      });
    }, INBOX_POLL_MS);
    try {
      const result = await active.next_turn();
      if (input.stopped()) throw new Error(STOPPED);
      if (result.is_error) throw new Error(result.text || "Claude returned an error");
      return result;
    } catch (error) {
      await input.poll();
      throw input.stopped() ? new Error(STOPPED) : error;
    } finally {
      clearInterval(watcher);
    }
  };

  // What Claude last said when it finished, kept for the Report button.
  let last_done = { text: "", remaining: "" };

  // Sends a message and keeps talking until Claude says the work is done.
  const converse = async (active: claude_session, first: string): Promise<string> => {
    active.send(first);
    for (;;) {
      const status = parse_status((await turn(active)).text);
      await input.poll();
      const typed = input.take_texts();
      if (typed.length) {
        active.send(typed.join("\n\n")); // written while Claude was busy: it reads that before anything else happens
        continue;
      }
      if (status.state === "done") {
        last_done = { text: status.text || status.summary, remaining: status.remaining };
        return status.summary || status.text.slice(0, 1200);
      }
      await wait_for_user(status.state === "blocked" ? "blocked" : "input", status.summary || status.text.slice(-300));
      active.send(input.take_texts().join("\n\n"));
    }
  };

  const events = (event: session_event) => {
    if (event.kind === "text") {
      const shown = parse_status(event.text).text;
      if (shown) say("text", shown);
    } else {
      say("tool", event.line);
      if (event.name === "Edit" || event.name === "Write") void update_job(item.id, task.id, { step: "coding" });
    }
  };

  return { move, input, link, say, converse, wait_for_user, events, flush: () => chain, last_done: () => last_done };
}

// Runs every step in order and records each one, so the UI can show exactly where it is.
export async function run_pr_job(item: project, task: task_item, job_id: string): Promise<void> {
  const { move, input, link, say, converse, wait_for_user, events, flush, last_done } = open_run(item, task);
  const extra_checks = item.tests?.commands ?? [];
  const blocked_by_tests = item.tests?.gate === "block";
  const secrets = await load_project_secret_values(item.id).catch(() => ({ env: {}, files: [] }));
  let cleanup_secrets: (() => Promise<void>) | null = null;
  let space: workspace | null = null;
  let session: claude_session | null = null;

  try {
    await move("preparing");
    await update_job(item.id, task.id, { gate: item.tests?.gate ?? null });
    await start_chat(item.id, task.id, `Started on “${task.title}”.`);
    emit_event({ kind: "working", title: "Working on it", body: task.title, project_id: item.id, task_id: task.id });
    await auto_move(item.id, task.id, "in_progress", "Pull request started");
    await check_repo(item.folder_path);
    space = await one_at_a_time(item.folder_path, () => create_workspace(item.folder_path, task, job_id, item.github?.default_branch));
    await update_job(item.id, task.id, { branch: space.branch });

    await move("analyzing");
    session = start_claude_session(space.worktree, events, pc_folders(item));
    const summary = await converse(session, build_agent_prompt(task, item.tests));
    await update_job(item.id, task.id, { message: summary });

    // Tests run on the finished change with the project's saved env vars & service key files materialized.
    // Secret files are always removed before committing so they can never enter a PR.
    cleanup_secrets = await materialize_secret_files(space.worktree, secrets.files);
    let report: test_report;
    for (let round = 0; ; round++) {
      await move("testing", "Running the project's tests");
      say("status", "Running the project's tests…");
      report = await run_all_tests(space.worktree, undefined, extra_checks, secrets.env);
      await update_job(item.id, task.id, { tests: report });
      say("tests", describe_report(report));
      if (!tests_failed(report)) break;
      emit_event({ kind: "failed", title: "Tests failed", body: task.title, project_id: item.id, task_id: task.id });
      if (round < TEST_FIX_ROUNDS) {
        await move("coding", "Fixing failing tests");
        await converse(session, build_fix_prompt(describe_report(report)));
        continue;
      }
      await wait_for_user("tests", blocked_by_tests ? "Checks still fail after Claude tried to fix them. This project requires them to pass before anything is pushed. Tell Claude what to do, or stop." : "Tests still fail after Claude tried to fix them. Tell Claude what to do, open the PR anyway, or stop.");
      if (input.actions.includes("open_anyway")) {
        input.actions = [];
        if (!blocked_by_tests) break;
        say("status", "Not opened: this project requires every check to pass first (Project settings, Tests).");
      }
      await converse(session, input.take_texts().join("\n\n"));
    }

    await cleanup_secrets?.();
    cleanup_secrets = null;
    await move("committing");
    await commit_changes(task, summary, space);
    await move("pushing");
    await git(space.worktree, "push", "-u", "origin", space.branch);
    await move("opening_pr");
    const pr_url = await open_pr(item, task, summary, space, report);
    say("status", `Draft pull request opened: ${pr_url}`);
    await update_job(item.id, task.id, { status: "done", step: null, waiting_for: null, message: null, pr_url, finished_at: new Date().toISOString(), report: await build_report(space, report, 1, last_done()) });
    // The pull request is raised, so the task counts as done. Rework on it moves it back to in progress, then done again.
    await auto_move(item.id, task.id, "done", "Pull request raised");
    emit_event({ kind: "pr_raised", title: "Pull request raised", body: `${task.title}: ready to review and merge`, project_id: item.id, task_id: task.id, url: pr_url });

    session.close();
    session = null;
  } catch (error) {
    const message = (error as Error).message;
    const unavailable = message === STOPPED ? null : as_unavailable(error);
    if (unavailable) {
      // Claude hit its limit or was signed out. The server keeps the job and starts it again from the beginning
      // once Claude works, so nothing is marked failed.
      say("status", `Paused: ${unavailable.message}. This starts again by itself when the limit resets or you switch account.`);
      await update_job(item.id, task.id, { status: "queued", step: null, waiting_for: null, message: `Waiting for Claude: ${unavailable.message}`, finished_at: null });
      throw unavailable;
    }
    say("status", message === STOPPED ? STOPPED : `Stopped: ${message}`);
    await update_job(item.id, task.id, { status: "failed", waiting_for: null, message, finished_at: new Date().toISOString() });
    if (message !== STOPPED) emit_event({ kind: "failed", title: "Pull request failed", body: `${task.title}: ${message}`, project_id: item.id, task_id: task.id });
  } finally {
    session?.kill();
    await cleanup_secrets?.();
    await flush();
    await clean_up(item.folder_path, space);
  }
}

// You wrote in the chat after the pull request was opened. Claude starts again on the same branch, with the chat so far,
// does what you asked, tests it, and pushes to the same pull request. The pull request stays "done" if anything goes wrong.
export async function run_follow_up(item: project, task: task_item, pr: pr_job, job_id: string): Promise<void> {
  const { move, input, say, converse, events, flush, last_done } = open_run(item, task);
  const extra_checks = item.tests?.commands ?? [];
  const blocked_by_tests = item.tests?.gate === "block";
  const secrets = await load_project_secret_values(item.id).catch(() => ({ env: {}, files: [] }));
  let cleanup_secrets: (() => Promise<void>) | null = null;
  const branch = pr.branch;
  let space: workspace | null = null;
  let session: claude_session | null = null;
  let typed: string[] = [];
  let waiting_for_claude = false;
  try {
    if (!branch || !pr.pr_url) throw new Error("There is no pull request branch to continue on.");
    await move("preparing", "Picking up your message");
    await input.poll();
    if (!input.texts.length) return; // already handled by an earlier run
    await auto_move(item.id, task.id, "in_progress", "Rework on the pull request started", true, true);
    await check_repo(item.folder_path);
    const worktree = path.join(get_data_dir(), "worktrees", job_id);
    const base = await one_at_a_time(item.folder_path, async () => {
      await git(item.folder_path, "fetch", "origin", branch);
      await git(item.folder_path, "worktree", "add", "-B", branch, worktree, `origin/${branch}`);
      return find_base(item.folder_path, item.github?.default_branch);
    });
    space = { base, branch, worktree };

    session = start_claude_session(worktree, events, pc_folders(item));
    const history = (await read_chat(item.id, task.id).catch(() => null))?.messages ?? [];
    typed = input.take_texts();
    let first = build_follow_up_prompt(task, pr.pr_url, history, typed, item.tests);
    while (typed.length) {
      await move("coding", "Working on your message");
      const summary = await converse(session, first);
      if (await git(worktree, "status", "--porcelain")) {
        await move("testing", "Running the project's tests");
        say("status", "Running the project's tests…");
        cleanup_secrets = await materialize_secret_files(worktree, secrets.files);
        let report = await run_all_tests(worktree, undefined, extra_checks, secrets.env);
        for (let round = 0; tests_failed(report) && round < TEST_FIX_ROUNDS; round++) {
          say("tests", describe_report(report));
          await move("coding", "Fixing failing tests");
          await converse(session, build_fix_prompt(describe_report(report)));
          report = await run_all_tests(worktree, undefined, extra_checks, secrets.env);
        }
        await cleanup_secrets?.();
        cleanup_secrets = null;
        say("tests", describe_report(report));
        await update_job(item.id, task.id, { tests: report });
        if (tests_failed(report) && blocked_by_tests) {
          say("status", "Not pushed: some checks still fail, and this project requires every check to pass first. The changes from this round were not kept. Tell me what to change.");
          break;
        }
        await move("committing");
        await commit_changes(task, summary, space);
        await move("pushing");
        await git(worktree, "push", "origin", branch);
        const preview = (await read_jobs(item.id))[task.id]?.preview;
        if (preview) await update_job(item.id, task.id, { preview: { ...preview, outdated: true } });
        say("status", tests_failed(report) ? "Pushed to the pull request, but some tests still fail." : "Pushed to the pull request.");
        const rounds = ((await read_jobs(item.id))[task.id]?.report?.rounds ?? 1) + 1;
        await update_job(item.id, task.id, { report: await build_report(space, report, rounds, last_done()) });
      }
      await update_job(item.id, task.id, { status: "done", step: null, waiting_for: null, message: null, finished_at: new Date().toISOString() });
      await auto_move(item.id, task.id, "done", "Rework pushed to the pull request");
      await input.poll(); // written while this was finishing: handled now, in the same session
      typed = input.take_texts();
      first = typed.join("\n\n");
    }
  } catch (error) {
    const message = (error as Error).message;
    const unavailable = message === STOPPED ? null : as_unavailable(error);
    if (unavailable) {
      // Your message goes back to be read again, and the server runs this follow-up once Claude works.
      waiting_for_claude = true;
      say("status", `Paused: ${unavailable.message}. Your message is kept and handled when the limit resets or you switch account.`);
      await return_to_inbox(item.id, task.id, [...typed, ...input.take_texts()]);
      throw unavailable;
    }
    say("status", message === STOPPED ? STOPPED : `Could not finish that: ${message}`);
    if (message !== STOPPED) emit_event({ kind: "failed", title: "Follow-up failed", body: `${task.title}: ${message}`, project_id: item.id, task_id: task.id });
  } finally {
    session?.kill();
    await cleanup_secrets?.();
    await flush();
    await update_job(item.id, task.id, { status: "done", step: null, waiting_for: null, message: waiting_for_claude ? "Waiting for Claude to handle your message." : null });
    await auto_move(item.id, task.id, "done", "Rework finished"); // the pull request is still open, so the task is done again whatever happened
    await clean_up(item.folder_path, space);
  }
}

// The numbers the Report shows about tests: created is read from the diff, the rest from each suite's own summary.
export function build_test_stats(diff: string, tests: test_report): pr_test_stats {
  const created = count_new_tests(diff);
  const counted = tests.results.filter((result) => result.counts);
  const sum = (key: "passed" | "failed" | "skipped") => counted.reduce((total, result) => total + (result.counts?.[key] ?? 0), 0);
  return {
    created: created.created, created_files: created.files.slice(0, 40),
    passed: sum("passed"), failed: sum("failed"), skipped: sum("skipped"),
    counted: counted.length > 0 && counted.length === tests.results.filter((result) => result.status !== "skipped").length,
    suites_passed: tests.results.filter((result) => result.status === "passed").length,
    suites_failed: tests.results.filter((result) => result.status === "failed").length,
  };
}

// What the Report button shows: what changed, what is left, which files. Written after every push.
async function build_report(space: workspace, tests: test_report, rounds: number, said: { text: string; remaining: string }): Promise<pr_report> {
  const files = (await git(space.worktree, "diff", "--name-only", `${space.base}...HEAD`).catch(() => "")).split(String.fromCharCode(10)).filter(Boolean).slice(0, 60);
  const failing = tests.results.filter((result) => result.status === "failed").map((result) => result.name);
  const remaining = [said.remaining.trim(), failing.length ? `Tests still failing: ${failing.join(", ")}.` : ""].filter(Boolean).join(" ");
  const diff = await git(space.worktree, "diff", "--unified=0", `${space.base}...HEAD`).catch(() => "");
  return { solution: said.text.slice(0, 2500), remaining: remaining.slice(0, 1200), files, rounds, tests: build_test_stats(diff, tests), updated_at: new Date().toISOString() };
}

async function commit_changes(task: task_item, plan: string, space: workspace): Promise<void> {
  await git(space.worktree, "add", "-A");
  const staged = (await git(space.worktree, "diff", "--cached", "--name-only")).split("\n").filter(Boolean);
  const committed = (await git(space.worktree, "diff", "--name-only", `${space.base}...HEAD`)).split("\n").filter(Boolean);
  const all = [...new Set([...staged, ...committed])];
  if (!all.length) throw new Error("Claude finished but changed no files.");
  const blocked = all.find((file) => SENSITIVE_PATH.test(file));
  if (blocked) throw new Error(`Stopped: the change touches a sensitive file (${blocked}).`);
  if (staged.length) await git(space.worktree, "commit", "-m", task.title.slice(0, COMMIT_TITLE_MAX), "-m", plan);
}

function pr_body(task: task_item, plan: string, report: test_report): string {
  const source = task.url ? `[${task.origin}](${task.url})` : task.origin;
  const mark = { passed: "✅", failed: "❌", skipped: "➖" } as const;
  const tests = report.results.map((result) => `- ${mark[result.status]} ${result.name}: ${result.summary}`).join("\n");
  return `## What\n${plan}\n\n## Task\n${task.title}\nFrom ${task.source}: ${source}\n\n## Tests\n${tests}\n\n## Notes\nOpened by Assistant using Claude, as a draft. Read the diff before merging.`;
}

async function open_pr(item: project, task: task_item, plan: string, space: workspace, report: test_report): Promise<string> {
  const base = space.base.replace(/^origin\//, "");
  const repo_args = item.github?.repo ? ["--repo", item.github.repo] : [];
  const output = await gh(space.worktree, "pr", "create", ...repo_args, "--draft", "--title", task.title, "--body", pr_body(task, plan, report), "--base", base, "--head", space.branch);
  const url = as_safe_url(output.split("\n").pop()?.trim());
  if (!url) throw new Error("The PR was created but GitHub did not return its link.");
  return url;
}

async function clean_up(repo: string, space: workspace | null): Promise<void> {
  if (!space) return;
  // On Windows the folder can stay locked for a moment after Claude, git or an antivirus scan lets go (EBUSY).
  // Retry for a few seconds, and if it is still locked leave it for `git worktree prune`: the pull request is already done.
  const retry = { recursive: true, force: true, maxRetries: 10, retryDelay: 500 };
  await git(repo, "worktree", "remove", "--force", space.worktree).catch(() => rm(space.worktree, retry)).catch(() => undefined);
  // Prune takes its turn like adding a worktree: run beside another job's `worktree add` it deletes that job's
  // half-made worktree record, and the add fails with "Unable to create ... index.lock".
  await one_at_a_time(repo, () => git(repo, "worktree", "prune")).catch(() => undefined);
}
