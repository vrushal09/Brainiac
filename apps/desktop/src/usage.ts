/**
 * Usage of the agent CLIs on this PC, read from their own local logs (read only; only the Claude plan limits are asked of Anthropic, see claude-quota.ts):
 * Claude Code's session files under <config dir>/projects and Codex's rollout files under <codex home>/sessions. Antigravity keeps no token log; its CLI is asked for its limits.
 * "By Brainiac" is every session that ran inside a brainiac-runner worktree or run folder.
 */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { AgentKind, DesktopAgentUsage, DesktopUsage, DesktopUsageWindow } from '@brainiac/domain';
import { parseAntigravityUsage } from '../../../packages/runner/src/antigravity.js';
import { exec } from '../../../packages/runner/src/exec.js';
import { claudeQuota } from './claude-quota.js';

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const MAX_FILES = 400;
const APP_FOLDER = /[\\/]\.(?:brainiac|yg)-runner[\\/]/i;

interface Sample { at: number; tokens: number; brainiac: boolean; model: string; session: string }
interface Limit { percent: number; resetsAt: number | null; at: number }
export interface Scan { samples: Sample[]; limits: { fiveHour: Limit | null; week: Limit | null } }

async function listFiles(root: string, depth: number, pick: (name: string) => boolean, since: number): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, left: number) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (left > 0) await walk(path, left - 1); }
      else if (pick(entry.name)) out.push(path);
    }
  };
  await walk(root, depth);
  const dated = await Promise.all(out.map(async (file) => ({ file, at: (await stat(file).catch(() => null))?.mtimeMs ?? 0 })));
  return dated.filter((f) => f.at >= since).sort((a, b) => b.at - a.at).slice(0, MAX_FILES).map((f) => f.file);
}

async function eachLine(file: string, on: (line: Record<string, unknown>) => void) {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const text of lines) {
      try { on(JSON.parse(text) as Record<string, unknown>); } catch { /* a half-written line */ }
    }
  } finally { lines.close(); stream.destroy(); }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const rec = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
const time = (v: unknown) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isNaN(t) ? 0 : t; };

export async function scanClaude(configDirs: string[], now: number): Promise<Scan> {
  const samples: Sample[] = [];
  const seen = new Set<string>();
  for (const dir of configDirs) {
    for (const file of await listFiles(join(dir, 'projects'), 1, (n) => n.endsWith('.jsonl'), now - WEEK)) {
      await eachLine(file, (entry) => {
        if (entry.type !== 'assistant') return;
        const message = rec(entry.message);
        const usage = rec(message.usage);
        const at = time(entry.timestamp);
        const id = typeof message.id === 'string' ? message.id + ':' + String(entry.requestId ?? '') : '';
        if (!at || !Object.keys(usage).length || (id && seen.has(id))) return;
        if (id) seen.add(id);
        // Cache reads are cheap re-reads of the same context; counting them would swamp the real work.
        const tokens = num(usage.input_tokens) + num(usage.output_tokens) + num(usage.cache_creation_input_tokens);
        const model = typeof message.model === 'string' ? message.model : '';
        if (tokens && !model.startsWith('<')) samples.push({ at, tokens, brainiac: APP_FOLDER.test(String(entry.cwd ?? '')), model, session: file });
      });
    }
  }
  // The logs carry no quota; readUsage asks for it.
  return { samples, limits: { fiveHour: null, week: null } };
}

export async function scanCodex(codexHome: string, now: number): Promise<Scan> {
  const samples: Sample[] = [];
  const limits: Scan['limits'] = { fiveHour: null, week: null };
  for (const file of await listFiles(join(codexHome, 'sessions'), 3, (n) => n.endsWith('.jsonl'), now - WEEK)) {
    let brainiac = false;
    let model = '';
    let lastTotal = -1;
    await eachLine(file, (entry) => {
      const payload = rec(entry.payload);
      const at = time(entry.timestamp);
      if (entry.type === 'session_meta') brainiac = APP_FOLDER.test(String(payload.cwd ?? ''));
      else if (entry.type === 'turn_context' && typeof payload.model === 'string') model = payload.model;
      else if (entry.type === 'event_msg' && payload.type === 'token_count' && at) {
        const info = rec(payload.info);
        const total = num(rec(info.total_token_usage).total_tokens);
        const last = rec(info.last_token_usage);
        // Codex repeats an event when nothing was spent in between.
        if (total && total !== lastTotal) {
          lastTotal = total;
          const tokens = num(last.input_tokens) - num(last.cached_input_tokens) + num(last.output_tokens);
          if (tokens > 0) samples.push({ at, tokens, brainiac, model, session: file });
        }
        const rate = rec(payload.rate_limits);
        for (const [key, slot] of [['primary', 'fiveHour'], ['secondary', 'week']] as const) {
          const w = rec(rate[key]);
          if (typeof w.used_percent !== 'number') continue;
          const resetsAt = typeof w.resets_at === 'number' ? w.resets_at * 1000 : typeof w.resets_in_seconds === 'number' ? at + w.resets_in_seconds * 1000 : null;
          if ((limits[slot]?.at ?? 0) <= at) limits[slot] = { percent: w.used_percent, resetsAt, at };
        }
      }
    });
  }
  return { samples, limits };
}

function windowOf(samples: Sample[], length: number, limit: Limit | null, now: number): DesktopUsageWindow {
  // A limit whose reset time has passed describes a window that is over.
  const live = limit && (limit.resetsAt === null || limit.resetsAt > now) ? limit : null;
  // The provider's window starts a fixed time before it resets; without one, the last `length` is counted.
  const since = live?.resetsAt ? live.resetsAt - length : now - length;
  const inside = samples.filter((s) => s.at >= since);
  return {
    tokens: inside.reduce((n, s) => n + s.tokens, 0),
    brainiacTokens: inside.filter((s) => s.brainiac).reduce((n, s) => n + s.tokens, 0),
    percent: live ? Math.min(100, Math.max(0, live.percent)) : null,
    resetsAt: live?.resetsAt ?? null,
  };
}

export function summarize(agent: AgentKind, scan: Scan, now: number): DesktopAgentUsage {
  const week = scan.samples.filter((s) => s.at >= now - WEEK);
  const models = new Map<string, number>();
  for (const s of week) if (s.model) models.set(s.model, (models.get(s.model) ?? 0) + s.tokens);
  return {
    agent,
    fiveHour: windowOf(scan.samples, 5 * HOUR, scan.limits.fiveHour, now),
    week: windowOf(scan.samples, WEEK, scan.limits.week, now),
    sessions: new Set(week.map((s) => s.session)).size,
    brainiacSessions: new Set(week.filter((s) => s.brainiac).map((s) => s.session)).size,
    topModels: [...models].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([model, tokens]) => ({ model, tokens })),
  };
}

/** Asked at most every 5 minutes: each time starts the CLI, which calls Google. */
let antigravityLimits: { at: number; binary: string; limits: Scan['limits'] } | null = null;

export async function scanAntigravity(binary: string, now: number, run = exec): Promise<Scan> {
  if (!antigravityLimits || antigravityLimits.binary !== binary || now - antigravityLimits.at >= 300_000) {
    const { fiveHour, week } = parseAntigravityUsage((await run(binary, ['usage'], { timeoutMs: 30_000 })).stdout);
    antigravityLimits = { at: now, binary, limits: { fiveHour: fiveHour && { ...fiveHour, at: now }, week: week && { ...week, at: now } } };
  }
  return { samples: [], limits: antigravityLimits.limits };
}

export async function readUsage(extraClaudeDirs: string[], now = Date.now(), env: NodeJS.ProcessEnv = process.env, home = homedir(), antigravity: string | null = null): Promise<DesktopUsage> {
  const claudeDirs = [...new Set([env.CLAUDE_CONFIG_DIR || join(home, '.claude'), ...extraClaudeDirs])];
  const [claude, codex, agy] = await Promise.all([
    // The limits are those of the sign-in in the first folder, the one Claude Code itself uses.
    Promise.all([scanClaude(claudeDirs, now), claudeQuota(claudeDirs[0]!, now)])
      .then(([scan, limits]) => ({ ...scan, limits }))
      .catch(() => null),
    scanCodex(env.CODEX_HOME || join(home, '.codex'), now).catch(() => null),
    antigravity ? scanAntigravity(antigravity, now).catch(() => null) : null,
  ]);
  return { at: now, list: [claude && summarize('claude', claude, now), codex && summarize('codex', codex, now), agy && summarize('antigravity', agy, now)].filter((u) => !!u) };
}
