import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readUsage } from './usage.js';

// Files are written now, so "now" must be real for the file-age filter.
const NOW = Math.floor(Date.now() / 1000) * 1000;
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
let home: string;
/** JSON lines, ending with a half-written one. */
const lines = (items: object[]) => `${items.map((i) => JSON.stringify(i)).join('\n')}\n{"half`;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'brainiac-usage-'));
  await mkdir(join(home, '.claude', 'projects', 'p'), { recursive: true });
  const a = (id: string, hours: number, cwd: string, out: number) => ({
    type: 'assistant', timestamp: ago(hours), cwd, requestId: id,
    message: { id, model: 'claude-x', usage: { input_tokens: 10, output_tokens: out, cache_creation_input_tokens: 0, cache_read_input_tokens: 99999 } },
  });
  await writeFile(join(home, '.claude', 'projects', 'p', 'a.jsonl'), lines([
    a('m1', 1, 'C:\\Users\\me\\.brainiac-runner\\worktrees\\x', 90), a('m1', 1, 'C:\\Users\\me\\.brainiac-runner\\worktrees\\x', 90),
    a('m2', 2, 'D:\\work', 190), a('m3', 30, 'D:\\work', 290), a('m4', 24 * 9, 'D:\\work', 5000),
  ]));
  const day = join(home, '.codex', 'sessions', '2026', '12', '13');
  await mkdir(day, { recursive: true });
  const tc = (hours: number, total: number, last: number, pct: number) => ({
    type: 'event_msg', timestamp: ago(hours),
    payload: {
      type: 'token_count',
      info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: last, cached_input_tokens: 0, output_tokens: 0 } },
      rate_limits: { primary: { used_percent: pct, resets_at: (NOW + 3_600_000) / 1000 }, secondary: { used_percent: 5, resets_at: (NOW - 1000) / 1000 } },
    },
  });
  await writeFile(join(day, 'rollout-1.jsonl'), lines([
    { type: 'session_meta', timestamp: ago(3), payload: { cwd: '/home/me/.brainiac-runner/runs/r' } },
    { type: 'turn_context', timestamp: ago(3), payload: { model: 'gpt-x' } },
    tc(2, 100, 100, 10), tc(2, 100, 100, 10), tc(1, 250, 150, 25),
  ]));
});
afterAll(async () => { await rm(home, { recursive: true, force: true }); });

describe('usage', () => {
  it('sums Claude tokens once per message, split by Brainiac, ignoring cache reads and old messages', async () => {
    const claude = (await readUsage([], NOW, {}, home)).list.find((u) => u.agent === 'claude')!;
    expect(claude.fiveHour).toMatchObject({ tokens: 100 + 200, brainiacTokens: 100, percent: null });
    expect(claude.week.tokens).toBe(100 + 200 + 300);
    expect(claude).toMatchObject({ sessions: 1, brainiacSessions: 1, topModels: [{ model: 'claude-x', tokens: 600 }] });
  });
  it('reads Codex tokens, the Brainiac share and the live quota', async () => {
    const codex = (await readUsage([], NOW, {}, home)).list.find((u) => u.agent === 'codex')!;
    expect(codex.fiveHour).toMatchObject({ tokens: 250, brainiacTokens: 250, percent: 25 });
    expect(codex.fiveHour.resetsAt).toBe(NOW + 3_600_000);
    expect(codex.week.percent).toBeNull(); // its reset time has passed
  });
});
