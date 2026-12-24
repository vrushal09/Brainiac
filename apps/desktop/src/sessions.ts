/** Reads Claude Code's own session files (<config dir>/projects/<folder>/<session id>.jsonl). Read only. */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { DesktopMessage, DesktopSession } from '@brainiac/domain';

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SESSIONS = 100;
const MAX_MESSAGES = 200;
const HEAD_LINES = 200;
const MAX_TEXT = 20_000;

export interface Entry {
  type?: string;
  cwd?: string;
  aiTitle?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  message?: { content?: unknown };
}

type Block = { type?: string; text?: string; name?: string; input?: Record<string, unknown> };

export function toolLine(name: string, input: Record<string, unknown> = {}): string {
  const detail = ['command', 'file_path', 'pattern', 'url', 'description'].map((k) => input[k]).find((v) => typeof v === 'string') as string | undefined;
  return detail ? `${name}: ${detail.slice(0, 160)}` : name;
}

/** The readable parts of one line of a session file or of `--output-format stream-json`. */
export function messagesOf(entry: Entry): DesktopMessage[] {
  if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta || entry.isSidechain) return [];
  const role = entry.type;
  const content = entry.message?.content;
  const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content as Block[] : [];
  const out: DesktopMessage[] = [];
  for (const block of blocks) {
    if (block.type === 'text' && block.text?.trim()) {
      // Slash commands and injected reminders are stored as XML-like user text; nobody typed them.
      if (role === 'user' && block.text.trimStart().startsWith('<')) continue;
      out.push({ role, text: block.text.slice(0, MAX_TEXT) });
    } else if (block.type === 'tool_use' && block.name) {
      out.push({ role: 'tool', text: toolLine(block.name, block.input) });
    }
  }
  return out;
}

/** Calls `on` for each parsed line until it returns false. Half-written last lines are skipped. */
async function eachEntry(file: string, on: (entry: Entry) => boolean | void) {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let entry: Entry;
      try { entry = JSON.parse(line) as Entry; } catch { continue; }
      if (on(entry) === false) break;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
}

async function sessionFiles(configDir: string) {
  const projects = join(configDir, 'projects');
  const dirs = await readdir(projects).catch(() => [] as string[]);
  const nested = await Promise.all(dirs.map(async (dir) => {
    const names = await readdir(join(projects, dir)).catch(() => [] as string[]);
    return Promise.all(names.filter((n) => n.endsWith('.jsonl') && SESSION_ID.test(n.slice(0, -6))).map(async (name) => {
      const file = join(projects, dir, name);
      const info = await stat(file).catch(() => null);
      return info ? { id: name.slice(0, -6), file, updatedAt: info.mtimeMs } : null;
    }));
  }));
  return nested.flat().filter((f) => f !== null).sort((a, b) => b.updatedAt - a.updatedAt);
}

async function describe(file: { id: string; file: string; updatedAt: number }): Promise<DesktopSession | null> {
  let folder = '';
  let title = '';
  let first = '';
  let seen = 0;
  await eachEntry(file.file, (entry) => {
    folder ||= entry.cwd ?? '';
    if (entry.type === 'ai-title' && entry.aiTitle) title = entry.aiTitle;
    first ||= messagesOf(entry).find((m) => m.role === 'user')?.text ?? '';
    return ++seen < HEAD_LINES && !(folder && title);
  });
  const name = (title || first).replace(/\s+/g, ' ').trim().slice(0, 120);
  return folder && name ? { id: file.id, title: name, folder, updatedAt: Math.round(file.updatedAt) } : null;
}

export async function listSessions(configDir: string): Promise<DesktopSession[]> {
  const files = (await sessionFiles(configDir)).slice(0, MAX_SESSIONS);
  return (await Promise.all(files.map((f) => describe(f).catch(() => null)))).filter((s) => s !== null);
}

export async function findSession(configDir: string, id: string) {
  if (!SESSION_ID.test(id)) return null;
  const found = (await sessionFiles(configDir)).find((f) => f.id === id);
  return found ? { ...found, session: await describe(found) } : null;
}

export async function readTranscript(configDir: string, id: string): Promise<DesktopMessage[]> {
  const found = await findSession(configDir, id);
  if (!found) return [];
  const messages: DesktopMessage[] = [];
  await eachEntry(found.file, (entry) => {
    messages.push(...messagesOf(entry));
    if (messages.length > MAX_MESSAGES * 2) messages.splice(0, messages.length - MAX_MESSAGES);
  });
  return messages.slice(-MAX_MESSAGES);
}
