import { rm } from "node:fs/promises";
import path from "node:path";
import { ANALYZE_TIMEOUT_MS, BRANCH_SLUG_MAX, CODE_TIMEOUT_MS, COMMIT_TITLE_MAX, PR_BRANCH_PREFIX, PR_CODE_TOOLS, PR_READ_TOOLS } from "@/config/constants";
import { as_safe_url, as_text } from "@/features/tasks/task_parse";
import { ask_claude, ask_claude_json } from "@/shared/claude_runner";
import { get_data_dir } from "@/shared/data_store";
import type { pr_step, project, task_item } from "@/shared/types";
import { gh, git } from "./command_runner";
import { update_job } from "./pr_jobs";
import { build_analysis_prompt, build_code_prompt } from "./pr_prompts";

type workspace = { base: string; branch: string; worktree: string };

// Files that must never be committed by an automated change, even if the model wrote them.
const SENSITIVE_PATH = /(^|\/)\.env|\.pem$|\.key$|(^|\/)secrets?\//i;

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, BRANCH_SLUG_MAX);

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

async function find_base(repo: string): Promise<string> {
  const from_head = await git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "");
  if (from_head) return from_head;
  for (const guess of ["origin/main", "origin/master"]) {
    if (await git(repo, "rev-parse", "--verify", guess).catch(() => "")) return guess;
  }
  throw new Error("Could not find the default branch on origin.");
}

// A separate worktree on a new branch: your own working folder and branch are never touched.
async function create_workspace(repo: string, task: task_item, job_id: string): Promise<workspace> {
  const base = await find_base(repo);
  await git(repo, "fetch", "origin", base.replace(/^origin\//, ""));
  const branch = `${PR_BRANCH_PREFIX}${slugify(task.title) || "task"}-${job_id}`;
  const worktree = path.join(get_data_dir(), "worktrees", job_id);
  await git(repo, "worktree", "add", "-b", branch, worktree, base);
  return { base, branch, worktree };
}

async function analyze(task: task_item, space: workspace): Promise<string> {
  const answer = await ask_claude_json(build_analysis_prompt(task), { cwd: space.worktree, tools: PR_READ_TOOLS, timeout_ms: ANALYZE_TIMEOUT_MS });
  const verdict = (answer ?? {}) as Record<string, unknown>;
  if (verdict.feasible !== true) throw new Error(`Needs a human: ${as_text(verdict.reason, 240) || "not a clear code change"}`);
  return as_text(verdict.plan, 1200);
}

const write_code = (task: task_item, plan: string, space: workspace) =>
  ask_claude(build_code_prompt(task, plan), { cwd: space.worktree, tools: PR_CODE_TOOLS, permission_mode: "acceptEdits", timeout_ms: CODE_TIMEOUT_MS });

async function commit_changes(task: task_item, plan: string, space: workspace): Promise<void> {
  await git(space.worktree, "add", "-A");
  const staged = (await git(space.worktree, "diff", "--cached", "--name-only")).split("\n").filter(Boolean);
  if (!staged.length) throw new Error("Claude finished but changed no files.");
  const blocked = staged.find((file) => SENSITIVE_PATH.test(file));
  if (blocked) throw new Error(`Stopped: the change touches a sensitive file (${blocked}).`);
  await git(space.worktree, "commit", "-m", task.title.slice(0, COMMIT_TITLE_MAX), "-m", plan);
}

function pr_body(task: task_item, plan: string): string {
  const source = task.url ? `[${task.origin}](${task.url})` : task.origin;
  return `## What\n${plan}\n\n## Task\n${task.title}\nFrom ${task.source}: ${source}\n\n## Notes\nOpened by Assistant using Claude, as a draft. Read the diff before merging.`;
}

async function open_pr(task: task_item, plan: string, space: workspace): Promise<string> {
  const base = space.base.replace(/^origin\//, "");
  const output = await gh(space.worktree, "pr", "create", "--draft", "--title", task.title, "--body", pr_body(task, plan), "--base", base, "--head", space.branch);
  const url = as_safe_url(output.split("\n").pop()?.trim());
  if (!url) throw new Error("The PR was created but GitHub did not return its link.");
  return url;
}

async function clean_up(repo: string, space: workspace | null): Promise<void> {
  if (!space) return;
  await git(repo, "worktree", "remove", "--force", space.worktree).catch(() => rm(space.worktree, { recursive: true, force: true }));
}

// Runs every step in order and records each one, so the UI can show exactly where it is.
export async function run_pr_job(item: project, task: task_item, job_id: string): Promise<void> {
  const move = (step: pr_step, message?: string) => update_job(item.id, task.id, { step, ...(message ? { message } : {}) });
  let space: workspace | null = null;
  try {
    await move("preparing");
    await check_repo(item.folder_path);
    space = await create_workspace(item.folder_path, task, job_id);
    await update_job(item.id, task.id, { branch: space.branch });
    await move("analyzing");
    const plan = await analyze(task, space);
    await move("coding", plan);
    await write_code(task, plan, space);
    await move("committing");
    await commit_changes(task, plan, space);
    await move("pushing");
    await git(space.worktree, "push", "-u", "origin", space.branch);
    await move("opening_pr");
    const pr_url = await open_pr(task, plan, space);
    await update_job(item.id, task.id, { status: "done", step: null, pr_url, finished_at: new Date().toISOString() });
  } catch (error) {
    await update_job(item.id, task.id, { status: "failed", message: (error as Error).message, finished_at: new Date().toISOString() });
  } finally {
    await clean_up(item.folder_path, space);
  }
}
