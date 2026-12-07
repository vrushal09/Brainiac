import { spawn } from "node:child_process";
import { parse_counts } from "./test_stats";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { INSTALL_TIMEOUT_MS, TEST_OUTPUT_TAIL, TEST_TIMEOUT_MS } from "@/config/constants";
import type { test_report, test_result } from "@/shared/types";

type suite = { name: string; dir: string; command: string; install?: string };

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "vendor", "venv", ".venv", "__pycache__", "target", "coverage"]);
const NO_TEST_SCRIPT = /no test specified/i;
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

const has = (dir: string, ...names: string[]) => names.some((name) => existsSync(path.join(dir, name)));
const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

function node_suite(dir: string, name: string): suite | null {
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(read(path.join(dir, "package.json"))).scripts ?? {};
  } catch {
    return null;
  }
  if (!scripts.test || NO_TEST_SCRIPT.test(scripts.test)) return null;
  if (has(dir, "pnpm-lock.yaml")) return { name, dir, command: "pnpm test", install: "pnpm install --frozen-lockfile" };
  if (has(dir, "yarn.lock")) return { name, dir, command: "yarn test", install: "yarn install --frozen-lockfile" };
  return { name, dir, command: "npm test", install: has(dir, "package-lock.json") ? "npm ci" : "npm install" };
}

// One folder, one suite per ecosystem found. The commands are fixed strings: nothing from the repository is spliced into them.
function suites_in(dir: string, name: string): suite[] {
  const found: suite[] = [];
  const node = has(dir, "package.json") ? node_suite(dir, name) : null;
  if (node) found.push(node);
  const python_tests = has(dir, "pytest.ini", "conftest.py", "tox.ini") || /\[tool\.pytest|pytest/.test(read(path.join(dir, "pyproject.toml"))) || has(dir, "tests") && readdirSync(path.join(dir, "tests")).some((file) => /^test_.*\.py$|_test\.py$/.test(file));
  if (python_tests) found.push({ name, dir, command: "python -m pytest -q" });
  if (has(dir, "go.mod")) found.push({ name, dir, command: "go test ./..." });
  if (has(dir, "Cargo.toml")) found.push({ name, dir, command: "cargo test" });
  const dotnet = readdirSync(dir).some((file) => /\.(sln|csproj)$/.test(file));
  if (dotnet) found.push({ name, dir, command: "dotnet test" });
  if (has(dir, "pom.xml")) found.push({ name, dir, command: "mvn -q test" });
  if (has(dir, "gradlew.bat", "gradlew")) found.push({ name, dir, command: process.platform === "win32" ? "gradlew.bat test" : "./gradlew test" });
  return found;
}

// Looks at the repository root and one level below it, which covers a monorepo such as backend/ plus frontend/.
export function detect_suites(root: string): suite[] {
  const found = suites_in(root, "root");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) found.push(...suites_in(path.join(root, entry.name), entry.name));
  }
  return found;
}

type run_outcome = { code: number | null; output: string; timed_out: boolean };

export function run_shell(command: string, cwd: string, timeout_ms: number, base_env: NodeJS.ProcessEnv = process.env): Promise<run_outcome> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...base_env, CI: "1", FORCE_COLOR: "0" } });
    let output = "";
    let timed_out = false;
    const keep = (chunk: Buffer) => (output = (output + chunk).slice(-60_000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timed_out = true;
      if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill();
    }, timeout_ms);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: error.message, timed_out });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output: output.replace(ANSI, ""), timed_out });
    });
  });
}

const count = (text: string, pattern: RegExp) => Number(pattern.exec(text)?.[1] ?? NaN);

// Reads the pass and fail counts out of the common runners' summaries; falls back to the exit code.
function summarize(output: string, code: number | null, timed_out: boolean): string {
  if (timed_out) return "timed out";
  const passed = [/(\d+) passed/i, /^# pass (\d+)/im, /Tests:\s+(?:\d+ failed, )?(\d+) passed/i, /ok: (\d+)/i].map((p) => count(output, p)).find((n) => !Number.isNaN(n));
  const failed = [/(\d+) failed/i, /^# fail (\d+)/im, /Failures: (\d+)/i].map((p) => count(output, p)).find((n) => !Number.isNaN(n));
  const parts = [passed !== undefined ? `${passed} passed` : "", failed ? `${failed} failed` : ""].filter(Boolean);
  if (parts.length) return parts.join(", ");
  return code === 0 ? "passed" : `exited with code ${code ?? "?"}`;
}

const tail = (text: string) => text.trim().slice(-TEST_OUTPUT_TAIL);

async function run_suite(item: suite, extra_env?: Record<string, string>): Promise<test_result> {
  const started = Date.now();
  const env: NodeJS.ProcessEnv = extra_env && Object.keys(extra_env).length ? { ...process.env, ...extra_env } : process.env;
  const done = (status: test_result["status"], summary: string, output: string): test_result => ({ name: item.name, command: item.command, status, summary, output: tail(output), duration_ms: Date.now() - started, counts: parse_counts(output) });
  if (item.install && !existsSync(path.join(item.dir, "node_modules"))) {
    const install = await run_shell(item.install, item.dir, INSTALL_TIMEOUT_MS, env);
    if (install.code !== 0) return done("failed", `could not install dependencies (${item.install})`, install.output);
  }
  const result = await run_shell(item.command, item.dir, TEST_TIMEOUT_MS, env);
  return done(result.code === 0 && !result.timed_out ? "passed" : "failed", summarize(result.output, result.code, result.timed_out), result.output);
}

// Runs every test suite the repository has, one after the other, and reports each. No suite found is a result too.
export async function run_all_tests(
  root: string,
  on_progress?: (name: string) => void,
  extra_commands: string[] = [],
  extra_env?: Record<string, string>,
): Promise<test_report> {
  const suites = detect_suites(root);
  const results: test_result[] = [];
  for (const item of suites) {
    on_progress?.(item.name);
    results.push(await run_suite(item, extra_env));
  }
  // The commands you added for this project: each must exit with 0, like a suite.
  for (const command of extra_commands) {
    on_progress?.(command);
    results.push(await run_suite({ name: `check: ${command.slice(0, 60)}`, dir: root, command }, extra_env));
  }
  if (!suites.length && !extra_commands.length) results.push({ name: "repository", command: "-", status: "skipped", summary: "no test suite found in this project", output: "", duration_ms: 0 });
  return { ran_at: new Date().toISOString(), results };
}

export const tests_failed = (report: test_report) => report.results.some((result) => result.status === "failed");

export function describe_report(report: test_report): string {
  const icon = { passed: "✅", failed: "❌", skipped: "➖" } as const;
  const lines = report.results.map((result) => `${icon[result.status]} **${result.name}** — ${result.summary}${result.command === "-" ? "" : ` (\`${result.command}\`)`}`);
  const failing = report.results.filter((result) => result.status === "failed" && result.output);
  const details = failing.map((result) => `\n**${result.name} output (end):**\n\`\`\`\n${result.output}\n\`\`\``);
  return `**Test results**\n\n${lines.join("\n")}${details.join("")}`;
}
