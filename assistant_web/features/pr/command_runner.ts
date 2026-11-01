import { execFile } from "node:child_process";
import { COMMAND_BUFFER_BYTES, GIT_TIMEOUT_MS } from "@/config/constants";

const MESSAGE_MAX = 2000;

// Remotes can carry credentials (https://user:token@host). Never let them reach a message or a log.
const scrub = (text: string) => text.replace(/(https?:\/\/)[^@\s/]+@/g, "$1***@");

// Arguments are passed as an array, never through a shell, so task text can never become a command.
export function run_command(command: string, args: string[], cwd: string, timeout_ms = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const options = {
      cwd,
      timeout: timeout_ms,
      windowsHide: true,
      maxBuffer: COMMAND_BUFFER_BYTES,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, // fail instead of hanging on a password prompt
    };
    execFile(command, args, options, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      const detail = scrub((stderr || error.message).trim()).slice(0, MESSAGE_MAX);
      reject(new Error(`${command} ${args[0]} failed: ${detail}`));
    });
  });
}

export const git = (cwd: string, ...args: string[]) => run_command("git", args, cwd);
export const gh = (cwd: string, ...args: string[]) => run_command("gh", args, cwd);

// Git does not like two worktrees being added to one repository at the same moment, so that short step takes turns.
const repo_turns = new Map<string, Promise<unknown>>();
export function one_at_a_time<value>(repo: string, work: () => Promise<value>): Promise<value> {
  const run = (repo_turns.get(repo) ?? Promise.resolve()).catch(() => undefined).then(work);
  repo_turns.set(repo, run);
  return run;
}
