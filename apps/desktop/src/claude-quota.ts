/**
 * The 5-hour and weekly limits of the Claude plan signed in on this PC, from Anthropic's own usage endpoint
 * (the one Claude Code's /usage asks). The sign-in token Claude Code stored is read, sent to api.anthropic.com
 * only, and never kept or logged. The endpoint is undocumented: any failure just means no percentage.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Quota { percent: number; resetsAt: number | null; at: number }
export interface ClaudeQuota { fiveHour: Quota | null; week: Quota | null }

const URL = 'https://api.anthropic.com/api/oauth/usage';
const FRESH_MS = 60_000;
/** After the endpoint refuses (rate limit), it is left alone this long. */
const BACKOFF_MS = 5 * 60_000;
const NONE: ClaudeQuota = { fiveHour: null, week: null };

const rec = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});

let kept: { dir: string; value: ClaudeQuota; until: number } | null = null;

async function accessToken(configDir: string, now: number): Promise<string | null> {
  try {
    const oauth = rec(rec(JSON.parse(await readFile(join(configDir, '.credentials.json'), 'utf8'))).claudeAiOauth);
    if (typeof oauth.expiresAt === 'number' && oauth.expiresAt <= now) return null;
    return typeof oauth.accessToken === 'string' && oauth.accessToken ? oauth.accessToken : null;
  } catch {
    return null;
  }
}

export function parseQuota(body: unknown, at: number): ClaudeQuota {
  const one = (v: unknown): Quota | null => {
    const w = rec(v);
    if (typeof w.utilization !== 'number' || !Number.isFinite(w.utilization)) return null;
    const resetsAt = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
    return { percent: w.utilization, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt, at };
  };
  return { fiveHour: one(rec(body).five_hour), week: one(rec(body).seven_day) };
}

export async function claudeQuota(configDir: string, now: number, send: typeof fetch = fetch): Promise<ClaudeQuota> {
  if (kept && kept.dir === configDir && now < kept.until) return kept.value;
  const token = await accessToken(configDir, now);
  if (!token) return NONE;
  const last = kept?.dir === configDir ? kept.value : NONE;
  try {
    const res = await send(URL, {
      headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    const value = res.ok ? parseQuota(await res.json(), now) : last;
    kept = { dir: configDir, value, until: now + (res.status === 429 ? BACKOFF_MS : FRESH_MS) };
    return value;
  } catch {
    kept = { dir: configDir, value: last, until: now + FRESH_MS };
    return last;
  }
}
