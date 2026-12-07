import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { CLAUDE_TIMEOUT_MS } from "@/config/constants";
import { record_assistant_run } from "@/features/usage/token_ledger";
import { get_data_dir } from "@/shared/data_store";
import { read_model } from "@/shared/model_setting";
import { reply_tracker, type stream_event } from "./claude_reply";

const WORK_DIR_NAME = "claude_work";

export type claude_options = {
  cwd?: string; // default: a scratch folder, so analysis never lands in your project's session history
  tools?: string; // comma separated tool names; default "" means no tools at all
  permission_mode?: string; // "acceptEdits" lets Edit and Write run without a prompt
  timeout_ms?: number;
  model?: string; // default: the model picked in the header
};

function list_dirs(parent: string): string[] {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parent, entry.name));
  } catch {
    return [];
  }
}

// The Claude desktop app keeps claude at claude-code/<version>/<hash>/claude(.exe).
function find_desktop_binary(): string | null {
  const roots =
    process.platform === "win32"
      ? [path.join(process.env.APPDATA ?? "", "Claude", "claude-code")]
      : [path.join(homedir(), "Library", "Application Support", "Claude", "claude-code")];
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  for (const root of roots) {
    const versions = list_dirs(root).sort().reverse();
    for (const version_dir of versions) {
      for (const build_dir of list_dirs(version_dir)) {
        const candidate = path.join(build_dir, exe);
        if (existsSync(candidate)) return candidate;
      }
      const direct = path.join(version_dir, exe);
      if (existsSync(direct)) return direct;
    }
  }
  return null;
}

function find_on_path(): string | null {
  const names = process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"];
  const extra_dirs = process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin", path.join(homedir(), ".npm-global", "bin")] : [];
  for (const dir of [...(process.env.PATH ?? "").split(path.delimiter), ...extra_dirs]) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (dir && existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function find_claude_binary(): string {
  const explicit = process.env.CLAUDE_BIN;
  if (explicit && existsSync(explicit)) return explicit;
  const local_bin = path.join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  const found = find_on_path() ?? find_desktop_binary() ?? (existsSync(local_bin) ? local_bin : null);
  if (!found) throw new Error("Claude was not found. Install Claude Code or set CLAUDE_BIN in .env.local");
  return found;
}

export function extract_json(text: string): unknown {
  const unfenced = text.replace(/```(?:json)?/g, "").trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.search(/[[{]/);
    const end = Math.max(unfenced.lastIndexOf("}"), unfenced.lastIndexOf("]"));
    if (start < 0 || end <= start) throw new Error("Claude did not return JSON");
    return JSON.parse(unfenced.slice(start, end + 1));
  }
}

type cli_result = stream_event & { is_error?: boolean; usage?: Parameters<typeof record_assistant_run>[0]; modelUsage?: Record<string, unknown> };

async function resolve_cwd(options: claude_options): Promise<string> {
  if (options.cwd) return options.cwd;
  const work_dir = path.join(get_data_dir(), WORK_DIR_NAME);
  await mkdir(work_dir, { recursive: true });
  return work_dir;
}

function build_args(options: claude_options): string[] {
  const args = ["-p", "--model", options.model ?? read_model(), "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--tools", options.tools ?? "",
    // Only the prompt and the listed tools. Without these, the account's claude.ai connectors and every installed skill
    // are loaded too, and Claude can wander off into them instead of answering (seen in the code check).
    "--strict-mcp-config", "--disable-slash-commands", "--no-chrome"];
  if (options.permission_mode) args.push("--permission-mode", options.permission_mode);
  return args;
}

// Runs the signed-in Claude (your subscription) headless. No API key is used: the key is
// stripped from the environment so billing can never silently switch to the API.
// The prompt goes through stdin, so it never hits command-line length limits.
export async function ask_claude(prompt: string, options: claude_options = {}): Promise<string> {
  const binary = find_claude_binary();
  const cwd = await resolve_cwd(options);
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;

  return new Promise((resolve, reject) => {
    const child = spawn(binary, build_args(options), { cwd, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Claude took too long to answer"));
    }, options.timeout_ms ?? CLAUDE_TIMEOUT_MS);

    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`could not start Claude: ${error.message}`));
    });
    child.on("close", () => {
      clearTimeout(timer);
      let reported = "";
      try {
        // One JSON event per line. The answer is Claude's last message (see claude_reply.ts), not the "result" field.
        const reply = new reply_tracker();
        let parsed: cli_result | null = null;
        for (const line of stdout.split(/\r?\n/)) {
          if (!line.trim().startsWith("{")) continue;
          let event: cli_result;
          try {
            event = JSON.parse(line) as cli_result;
          } catch {
            continue;
          }
          if (event.type === "result") parsed = event;
          else reply.add(event);
        }
        if (!parsed) throw new Error("Claude ended without an answer");
        reported = parsed.result ?? "";
        void record_assistant_run(parsed.usage, Object.keys(parsed.modelUsage ?? {})[0]).catch(() => undefined); // counts toward the usage menu, even for failed answers
        if (parsed.is_error) throw new Error(parsed.result || "Claude returned an error");
        resolve(reply.answer(parsed.result));
      } catch (error) {
        const detail = [stderr.trim(), reported.trim()].filter(Boolean).join(" | ") || stdout.trim().slice(0, 500) || (error as Error).message;
        reject(new Error(`Claude failed: ${detail.slice(0, 2000)}`));
      }
    });
    child.stdin.end(prompt);
  });
}

export async function ask_claude_json(prompt: string, options: claude_options = {}): Promise<unknown> {
  return extract_json(await ask_claude(prompt, options));
}
