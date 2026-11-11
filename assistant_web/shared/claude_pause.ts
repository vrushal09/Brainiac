import { probe_claude } from "@/shared/claude_health";
import { ask_claude } from "@/shared/claude_runner";
import { read_json, write_json } from "@/shared/data_store";
import { emit_event } from "@/shared/events";
import { read_plan_limits } from "@/features/usage/plan_limits";
import { parse_reset, unavailable_kind_of, type unavailable_kind } from "./claude_limit_text";

// When Claude hits its usage limit or is signed out, jobs that need Claude wait instead of failing. The server checks
// every half minute and starts them again as soon as Claude works: the limit reset, the usage meter went down,
// or a different account signed in.

const PAUSE_FILE = "claude_pause.json";
const MIN_PAUSE_MS = 120_000; // after a pause, wait at least this long before trying, so a busy limit does not flap
const PING_EVERY_MS = 600_000; // with no reset time and no usage reading, try one tiny Claude call this often
const PING_TIMEOUT_MS = 60_000;
const FULL_PERCENT = 100;

export type claude_pause = {
  kind: unavailable_kind;
  message: string;
  account: string | null; // who was signed in when it stopped; a different account means try again at once
  resets_at: string | null;
  since: string;
  last_ping_at: string | null;
};

export class claude_unavailable extends Error {
  constructor(
    public kind: unavailable_kind,
    message: string,
  ) {
    super(message);
  }
}

// Claude's limit or sign-in message, shortened to the part worth showing.
const short_message = (text: string) => {
  const line = text.split("|").map((part) => part.trim()).find((part) => unavailable_kind_of(part)) ?? text;
  return line.replace(/^Claude failed:\s*/i, "").slice(0, 300);
};

// The error as a "Claude can't work right now" error, or null when it is any other problem.
export function as_unavailable(error: unknown): claude_unavailable | null {
  if (error instanceof claude_unavailable) return error;
  const text = String((error as Error)?.message ?? error ?? "");
  const kind = unavailable_kind_of(text);
  return kind ? new claude_unavailable(kind, short_message(text)) : null;
}

export const read_pause = () => read_json<claude_pause | null>(PAUSE_FILE, null).catch(() => null);

// When the window that is full resets, from Claude's own usage meter.
async function full_window_reset(): Promise<string | null> {
  try {
    const limits = await read_plan_limits();
    const full = [limits.five_hour, limits.seven_day].filter((window) => window && window.used_percent >= FULL_PERCENT);
    return full.map((window) => window!.resets_at).sort().reverse()[0] ?? null;
  } catch {
    return null;
  }
}

const describe_reset = (iso: string | null) =>
  iso ? `It starts again by itself at ${new Date(iso).toLocaleString("en-IN", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })}, or as soon as you switch account.` : "It starts again by itself as soon as Claude works again.";

// Called when a job failed because of Claude. Tells you once, not for every waiting job.
export async function start_pause(problem: claude_unavailable): Promise<claude_pause> {
  const current = await read_pause();
  const probe = await probe_claude().catch(() => null);
  const resets_at = problem.kind === "limit" ? (parse_reset(problem.message) ?? (await full_window_reset())) : null;
  const pause: claude_pause = {
    kind: probe?.status === "down" ? "signed_out" : problem.kind,
    message: problem.message,
    account: probe?.status === "ok" ? probe.account : null,
    resets_at: resets_at ?? current?.resets_at ?? null,
    since: current?.since ?? new Date().toISOString(),
    last_ping_at: null,
  };
  await write_json(PAUSE_FILE, pause);
  if (!current) {
    const title = pause.kind === "limit" ? "Claude limit reached" : "Claude is signed out";
    emit_event({ kind: "claude_down", title, body: `Jobs are waiting. ${describe_reset(pause.resets_at)}` });
  }
  return pause;
}

export async function end_pause(why: string, waiting: number): Promise<void> {
  if (!(await read_pause())) return;
  await write_json(PAUSE_FILE, null);
  emit_event({ kind: "claude_up", title: "Claude works again", body: `${why}. ${waiting ? `${waiting} waiting job${waiting === 1 ? "" : "s"} started again.` : ""}`.trim() });
}

export type resume_check = { resume: boolean; why: string };

// One look: may the waiting jobs start? Free checks first (sign-in, reset time, usage meter); a tiny Claude call only
// when nothing else can tell.
export async function check_resume(now = Date.now()): Promise<resume_check> {
  const pause = await read_pause();
  if (!pause) return { resume: true, why: "not paused" };
  const probe = await probe_claude().catch(() => null);
  if (!probe || probe.status === "down") return { resume: false, why: "signed out" };
  if (pause.kind === "signed_out") return { resume: true, why: `Signed in${probe.account ? ` as ${probe.account}` : ""}` };
  if (probe.account && pause.account && probe.account !== pause.account) return { resume: true, why: `Account changed to ${probe.account}` };
  if (now - Date.parse(pause.since) < MIN_PAUSE_MS) return { resume: false, why: "just paused" };
  if (pause.resets_at && now >= Date.parse(pause.resets_at)) return { resume: true, why: "The usage limit reset" };

  try {
    const limits = await read_plan_limits();
    const windows = [limits.five_hour, limits.seven_day].filter(Boolean);
    if (windows.length && windows.every((window) => window!.used_percent < FULL_PERCENT)) return { resume: true, why: "Claude usage is below the limit again" };
    if (windows.length) return { resume: false, why: "still at the limit" };
  } catch {
    // no usage reading: fall through to a tiny call
  }

  if (pause.last_ping_at && now - Date.parse(pause.last_ping_at) < PING_EVERY_MS) return { resume: false, why: "waiting" };
  await write_json(PAUSE_FILE, { ...pause, last_ping_at: new Date(now).toISOString() });
  try {
    await ask_claude("Reply with the single word OK.", { model: "haiku", timeout_ms: PING_TIMEOUT_MS });
    return { resume: true, why: "Claude answered again" };
  } catch {
    return { resume: false, why: "still unavailable" };
  }
}
