/** Reads Claude Code's `--output-format stream-json` output: one JSON event per line. */
import { RUN_MESSAGE_MAX, type RunMessage } from '@yg/domain';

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
interface Event { type?: string; session_id?: string; is_error?: boolean; result?: unknown; message?: { content?: Block[] } }

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** "Edit src/app.ts": what the agent is doing, never what a tool returned. */
function activity(block: Block, root: string) {
  const input = block.input ?? {};
  let target = String(input.file_path ?? input.command ?? input.pattern ?? input.path ?? '');
  const normal = (p: string) => p.replace(/\\/g, '/');
  if (root && normal(target).startsWith(`${normal(root)}/`)) target = normal(target).slice(normal(root).length + 1);
  return clip(`${block.name ?? 'Tool'} ${target.replace(/\s+/g, ' ')}`.trim(), 300);
}

/**
 * Recognizes the agent stopping on a usage/rate limit ("Claude AI usage limit reached|1760000000",
 * "5-hour limit reached ∙ resets 3pm"). `resetAt` (epoch ms) is set when the message says when it resets.
 */
export function detectLimit(text: string, now: number): { resetAt?: number } | null {
  if (!/(usage|rate|session|weekly|5-hour|\d+-hour)?\s*limit (reached|hit)|hit your ([\w-]+ )?(usage )?limit|out of (usage|credits)|rate_limit|quota exceeded|too many requests/i.test(text)) return null;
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

export function parseStream(text: string, root = ''): StreamResult {
  const out: StreamResult = { messages: [], other: [] };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event: Event;
    try { event = JSON.parse(line) as Event; } catch { out.other.push(line.trim()); continue; }
    if (typeof event.session_id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(event.session_id)) out.sessionId = event.session_id;
    if (event.type === 'result') out.result = { ok: !event.is_error, text: typeof event.result === 'string' ? event.result : '' };
    if (event.type !== 'assistant') continue;
    for (const block of event.message?.content ?? []) {
      if (block.type === 'text' && block.text?.trim()) out.messages.push({ role: 'agent', text: clip(block.text.trim(), RUN_MESSAGE_MAX) });
      else if (block.type === 'tool_use') out.messages.push({ role: 'activity', text: activity(block, root) });
    }
  }
  return out;
}
