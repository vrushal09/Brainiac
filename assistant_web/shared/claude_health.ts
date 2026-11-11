import { execFile } from "node:child_process";
import { find_claude_binary } from "@/shared/claude_runner";
import { read_json, update_json } from "@/shared/data_store";
import { emit_event } from "@/shared/events";
import type { claude_state } from "@/shared/types";

const STATUS_FILE = "claude_status.json";
const PROBE_TIMEOUT_MS = 20_000;

type probe = Pick<claude_state, "status" | "reason" | "fix" | "account">;

// Reads the output of `claude auth status`. Pure, so it can be tested without Claude.
export function parse_auth_status(stdout: string): probe {
  try {
    const info = JSON.parse(stdout) as { loggedIn?: boolean; email?: string };
    if (info.loggedIn === true) return { status: "ok", reason: null, fix: null, account: info.email ?? null };
    return { status: "down", reason: "Claude is signed out. Run `claude /login` in a terminal, then press Reconnect.", fix: "login", account: null };
  } catch {
    return { status: "down", reason: "Claude answered in a way the Assistant could not read.", fix: "retry", account: null };
  }
}

function run_auth_status(binary: string): Promise<probe> {
  return new Promise((resolve) => {
    execFile(binary, ["auth", "status"], { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (stdout.trim().startsWith("{")) return resolve(parse_auth_status(stdout));
      const timed_out = (error as { killed?: boolean } | null)?.killed === true;
      const reason = timed_out ? "Claude did not answer in time." : `Claude could not be started: ${error?.message ?? "no answer"}`;
      resolve({ status: "down", reason: reason.slice(0, 300), fix: "retry", account: null });
    });
  });
}

// A free check (no model call): is the Claude program there, and is it signed in with your subscription?
export async function probe_claude(): Promise<probe> {
  let binary: string;
  try {
    binary = find_claude_binary(); // looked up every time, so an update that moved claude.exe is picked up
  } catch (error) {
    return { status: "down", reason: (error as Error).message, fix: "install", account: null };
  }
  return run_auth_status(binary);
}

export const read_claude_state = () => read_json<claude_state | null>(STATUS_FILE, null);

// Probes, saves the result, and tells you only when it changes between working and not working.
export async function check_claude(): Promise<claude_state> {
  const result = await probe_claude();
  const now = new Date().toISOString();
  let changed = false;
  const next = await update_json<claude_state | null>(STATUS_FILE, null, (previous) => {
    changed = previous !== null && previous.status !== result.status;
    return { ...result, checked_at: now, since: previous && previous.status === result.status ? previous.since : now };
  });
  if (changed && next) {
    if (next.status === "down") emit_event({ kind: "claude_down", title: "Claude disconnected", body: next.reason ?? "" });
    else emit_event({ kind: "claude_up", title: "Claude is connected again", body: next.account ?? "" });
  }
  return next as claude_state;
}
