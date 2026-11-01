import { spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import path from "node:path";
import { INSTALL_TIMEOUT_MS, PREVIEW_BUILD_TIMEOUT_MS, PREVIEW_PROBE_MS, PREVIEW_START_MS, PREVIEW_TAIL } from "@/config/constants";
import { get_data_dir } from "@/shared/data_store";
import type { pr_job, pr_preview, project } from "@/shared/types";
import { git, one_at_a_time, run_command } from "./command_runner";
import { update_job } from "./pr_jobs";
import { run_shell } from "./test_runner";

export type preview_app = { dir: string; install: string; build: string | null; serve: (port: number) => string };

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "vendor"]);
const ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local"];
const DEPENDENCY_FILES = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
const POLL_MS = 500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const preview_dir = () => path.join(get_data_dir(), "worktrees");
const log_of = (worktree: string) => `${worktree}.log`;

// The commands are fixed strings, only the port number is added: nothing from the repository is spliced into them.
function app_in(dir: string): { app: preview_app; score: number } | null {
  let manifest: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
  const scripts = manifest.scripts ?? {};
  const packages = { ...manifest.dependencies, ...manifest.devDependencies };
  const pnpm = existsSync(path.join(dir, "pnpm-lock.yaml"));
  const yarn = existsSync(path.join(dir, "yarn.lock"));
  const manager = pnpm ? "pnpm" : yarn ? "yarn" : "npm";
  const install = pnpm ? "pnpm install --frozen-lockfile" : yarn ? "yarn install --frozen-lockfile" : existsSync(path.join(dir, "package-lock.json")) ? "npm ci" : "npm install";
  const exec = pnpm ? "pnpm exec" : yarn ? "yarn" : "npx";
  const build = scripts.build ? `${manager} run build` : null;

  // Next.js and Vite are told their port directly, so a custom start script with a fixed port cannot get in the way.
  if (packages.next && build) return { score: 2, app: { dir, install, build, serve: (port) => `${exec} next start -p ${port} -H 127.0.0.1` } };
  if (packages.vite && build) return { score: 2, app: { dir, install, build, serve: (port) => `${exec} vite preview --port ${port} --strictPort --host 127.0.0.1` } };
  const script = scripts.start ? "start" : scripts.dev ? "dev" : null;
  if (!script) return null;
  return { score: 1, app: { dir, install, build, serve: () => `${manager} run ${script}` } };
}

// Looks at the repository root and one level below it, like the tests do. A known web framework beats a plain start script.
export function detect_app(root: string): preview_app | null {
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith("."));
  const found = [root, ...folders.map((entry) => path.join(root, entry.name))].map(app_in).filter((item) => item !== null);
  return found.reduce<(typeof found)[number] | null>((best, item) => (!best || item.score > best.score ? item : best), null)?.app ?? null;
}

// The preview gets an empty data folder and no git or port settings from this server, so it can never touch the real one.
function preview_env(worktree: string, port?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, BROWSER: "none", ASSISTANT_DATA_DIR: path.join(worktree, "assistant_db") };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_") || name === "NODE_ENV" || name === "PORT") delete env[name];
  return port ? { ...env, PORT: String(port) } : env;
}

export function port_open(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: "localhost", timeout: PREVIEW_PROBE_MS });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function free_port(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

async function kill_tree(pid: number): Promise<void> {
  if (process.platform === "win32") await run_command("taskkill", ["/pid", String(pid), "/T", "/F"], process.cwd()).catch(() => undefined);
  else {
    try {
      process.kill(-pid);
    } catch {
      // already gone
    }
  }
}

// Only a preview still answering on its port is killed: after a reboot the saved process id may belong to something else.
export async function stop_process(preview: pr_preview): Promise<void> {
  if (preview.pid && preview.port && (await port_open(preview.port))) await kill_tree(preview.pid);
}

// A separate worktree on the pushed commit. Detached, because a follow-up has to be able to check out the branch itself.
// An earlier preview's worktree is reused, which keeps its dependencies and makes the next build quicker.
async function prepare_worktree(item: project, branch: string, worktree: string): Promise<string> {
  await git(item.folder_path, "fetch", "origin", branch);
  const sha = await git(item.folder_path, "rev-parse", `origin/${branch}`);
  if (existsSync(worktree)) {
    await git(worktree, "checkout", "--force", "--detach", sha);
    await git(worktree, "clean", "-fd");
  } else {
    await mkdir(path.dirname(worktree), { recursive: true });
    await one_at_a_time(item.folder_path, () => git(item.folder_path, "worktree", "add", "--detach", worktree, sha));
  }
  return sha;
}

// Settings files are never in the repository, and most apps will not start without them. This worktree never commits.
function copy_env_files(repo: string, worktree: string, app_dir: string): void {
  const source = path.join(repo, path.relative(worktree, app_dir));
  for (const name of ENV_FILES) {
    if (existsSync(path.join(source, name))) copyFileSync(path.join(source, name), path.join(app_dir, name));
  }
}

async function needs_install(app: preview_app, worktree: string, built_sha: string | null, sha: string): Promise<boolean> {
  if (!existsSync(path.join(app.dir, "node_modules"))) return true;
  if (!built_sha) return false;
  const changed = await git(worktree, "diff", "--name-only", built_sha, sha).catch(() => "package.json");
  return changed.split("\n").some((file) => DEPENDENCY_FILES.test(file));
}

async function run_step(command: string, app: preview_app, worktree: string, timeout_ms: number, what: string): Promise<void> {
  const result = await run_shell(command, app.dir, timeout_ms, preview_env(worktree));
  if (result.code === 0 && !result.timed_out) return;
  throw new Error(`${what} failed (${command}): ${result.timed_out ? "timed out" : result.output.trim().slice(-PREVIEW_TAIL)}`);
}

// Started on its own, so it keeps serving after this job ends. Its output goes to a log beside the worktree.
async function serve(app: preview_app, worktree: string): Promise<{ pid: number; port: number }> {
  const port = await free_port();
  const log = openSync(log_of(worktree), "w");
  const child = spawn(app.serve(port), { cwd: app.dir, shell: true, detached: true, windowsHide: true, stdio: ["ignore", log, log], env: preview_env(worktree, port) });
  closeSync(log);
  let exited = false;
  child.once("exit", () => (exited = true));
  child.once("error", () => (exited = true));
  child.unref();

  const deadline = Date.now() + PREVIEW_START_MS;
  while (Date.now() < deadline && !exited) {
    if (await port_open(port)) return { pid: child.pid as number, port };
    await sleep(POLL_MS);
  }
  if (child.pid) await kill_tree(child.pid);
  const output = await readFile(log_of(worktree), "utf8").catch(() => "");
  throw new Error(`The preview ${exited ? "stopped while starting" : `did not answer on port ${port}`}: ${output.trim().slice(-PREVIEW_TAIL) || "it printed nothing."}`);
}

// Builds the latest push of the pull request and serves it. Runs in the Assistant server when you press Preview.
export async function run_preview(item: project, pr: pr_job, job_id: string): Promise<void> {
  const last = pr.preview as pr_preview;
  const branch = pr.branch as string;
  const worktree = last.worktree ?? path.join(preview_dir(), `preview-${job_id}`);
  const progress = (message: string, patch: Partial<pr_preview> = {}) => update_job(item.id, pr.task_id, { preview: { ...last, worktree, status: "building", url: null, pid: null, port: null, message, ...patch } });

  try {
    await stop_process(last);
    await progress("Getting the latest push");
    const sha = await prepare_worktree(item, branch, worktree);
    const app = detect_app(worktree);
    if (!app) throw new Error("No web app found: Preview needs a package.json with a start or dev script, in the repository root or one folder below it.");
    copy_env_files(item.folder_path, worktree, app.dir);

    if (await needs_install(app, worktree, last.built_sha, sha)) {
      await progress("Installing dependencies");
      await run_step(app.install, app, worktree, INSTALL_TIMEOUT_MS, "Installing dependencies");
    }
    if (app.build && last.built_sha !== sha) {
      await progress("Building");
      await run_step(app.build, app, worktree, PREVIEW_BUILD_TIMEOUT_MS, "The build");
    }
    await progress("Starting");
    const { pid, port } = await serve(app, worktree);
    await update_job(item.id, pr.task_id, { preview: { status: "ready", message: null, url: `http://localhost:${port}`, port, pid, sha, built_sha: sha, worktree, outdated: false } });
  } catch (error) {
    await progress((error as Error).message, { status: "failed" });
  }
}

// Stops the preview and deletes its worktree. Returns false if Windows would not let go of the folder.
// No `worktree prune` here: the web app cannot take turns with the server's `worktree add`, and the server prunes after every job.
export async function remove_preview(repo: string, preview: pr_preview): Promise<boolean> {
  await stop_process(preview);
  const worktree = preview.worktree;
  if (!worktree) return true;
  const retry = { recursive: true, force: true, maxRetries: 10, retryDelay: 500 };
  await git(repo, "worktree", "remove", "--force", worktree).catch(() => rm(worktree, retry)).catch(() => undefined);
  await rm(log_of(worktree), { force: true }).catch(() => undefined);
  return !existsSync(worktree);
}
