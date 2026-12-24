/** Reads the `--output-format stream-json` output of Claude Code and Antigravity: one JSON event per line. */
import { RUN_MESSAGE_MAX, type RunMessage } from '@brainiac/domain';

export interface StreamLine { role: Extract<RunMessage['role'], 'agent' | 'activity'>; text: string }
export interface StreamResult {
  messages: StreamLine[];
  sessionId?: string;
  /** Present once the turn finished. */
  result?: { ok: boolean; text: string };
  /** Lines that are not events, e.g. errors printed by the CLI. */
  other: string[];
}

interface Block { type?: string; text?: string; name?: string; input?: Record<string, unknown> }
interface Event {
  type?: string; session_id?: string; is_error?: boolean; result?: unknown; message?: { content?: Block[] };
  /** Antigravity names its events here instead. */
  event?: string; conversation_id?: string;
  step_update?: { conversation_id?: string; step_index?: number; state?: string; step_type?: string; text_delta?: string; tool_name?: string; tool_info?: { parameters?: Record<string, unknown> } };
}

const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** "Edit src/app.ts": what the agent is doing, never what a tool returned. */
function activity(block: Block, root: string) {
  const input = block.input ?? {};
  let target = String(input.file_path ?? input.command ?? input.pattern ?? input.path ?? input.CommandLine ?? input.Path ?? input.AbsolutePath ?? '');
  const normal = (p: string) => p.replace(/\\/g, '/');
  if (root && normal(target).startsWith(`${normal(root)}/`)) target = normal(target).slice(normal(root).length + 1);
  return clip(`${block.name ?? 'Tool'} ${target.replace(/\s+/g, ' ')}`.trim(), 300);
}

/**
 * Recognizes the agent stopping on a usage/rate limit ("Claude AI usage limit reached|1760000000",
 * "5-hour limit reached ∙ resets 3pm"). `resetAt` (epoch ms) is set when the message says when it resets.
 */
export function detectLimit(text: string, now: number): { resetAt?: number } | null {
  if (!/(usage|rate|session|weekly|5-hour|\d+-hour)?\s*limit (reached|hit)|resource_exhausted|quota (reached|exhausted)|exhausted your [\w ]*quota|hit your ([\w-]+ )?(usage )?limit|out of (usage|credits)|rate_limit|quota exceeded|too many requests/i.test(text)) return null;
  const epoch = /limit reached\s*\|\s*(\d{10,13})/i.exec(text)?.[1];
  if (epoch) {
    const n = Number(epoch);
    return { resetAt: epoch.length === 10 ? n * 1000 : n };
  }
  const at = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(text);
  if (at) {
    let hour = Number(at[1]) % 12;
    if (at[3]!.toLowerCase() === 'pm') hour += 12;
    const when = new Date(now);
    when.setHours(hour, Number(at[2] ?? 0), 0, 0);
    if (when.getTime() <= now) when.setDate(when.getDate() + 1);
    return { resetAt: when.getTime() };
  }
  return {};
}

/** Antigravity sends a reply in pieces; `partial` holds the unfinished ones between two reads of the log. */
function antigravityEvent(event: Event, out: StreamResult, root: string, partial: Record<string, string>) {
  const id = event.conversation_id ?? event.step_update?.conversation_id ?? (event.result as { conversation_id?: unknown } | undefined)?.conversation_id;
  if (typeof id === 'string' && SESSION_ID.test(id)) out.sessionId = id;
  if (event.event === 'result') {
    const result = (event.result ?? {}) as { status?: string; response?: string; error?: string };
    const ok = result.status === 'SUCCESS';
    out.result = { ok, text: (ok ? result.response : result.error ?? result.response)?.trim() ?? '' };
  }
  const step = event.step_update;
  if (!step) return;
  const key = String(step.step_index ?? 0);
  if (step.step_type === 'agent_response') {
    if (step.text_delta) partial[key] = (partial[key] ?? '') + step.text_delta;
    if (step.state === 'ACTIVE') return;
    const text = partial[key]?.trim();
    delete partial[key];
    if (text) out.messages.push({ role: 'agent', text: clip(text, RUN_MESSAGE_MAX) });
  } else if (step.step_type === 'tool' && step.state !== 'ACTIVE') {
    out.messages.push({ role: 'activity', text: activity({ name: step.tool_name ?? 'Tool', input: step.tool_info?.parameters ?? {} }, root) });
  }
}

export function parseStream(text: string, root = '', partial: Record<string, string> = {}): StreamResult {
  const out: StreamResult = { messages: [], other: [] };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event: Event;
    try { event = JSON.parse(line) as Event; } catch { out.other.push(line.trim()); continue; }
    if (typeof event.event === 'string') { antigravityEvent(event, out, root, partial); continue; }
    if (typeof event.session_id === 'string' && SESSION_ID.test(event.session_id)) out.sessionId = event.session_id;
    if (event.type === 'result') out.result = { ok: !event.is_error, text: typeof event.result === 'string' ? event.result : '' };
    if (event.type !== 'assistant') continue;
    for (const block of event.message?.content ?? []) {
      if (block.type === 'text' && block.text?.trim()) out.messages.push({ role: 'agent', text: clip(block.text.trim(), RUN_MESSAGE_MAX) });
      else if (block.type === 'tool_use') out.messages.push({ role: 'activity', text: activity(block, root) });
    }
  }
  return out;
}
