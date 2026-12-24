import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeQuota } from './claude-quota.js';

const NOW = 1_800_000_000_000;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brainiac-quota-'));
  await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'test-token', expiresAt: NOW + 3_600_000 } }));
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe('claude quota', () => {
  it('asks only Anthropic, reads both windows and keeps the answer for a minute', async () => {
    const asked: string[] = [];
    const send = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ five_hour: { utilization: 42, resets_at: new Date(NOW + 1000).toISOString() }, seven_day: null }));
    }) as unknown as typeof fetch;
    const first = await claudeQuota(dir, NOW, send);
    expect(first).toEqual({ fiveHour: { percent: 42, resetsAt: NOW + 1000, at: NOW }, week: null });
    expect(await claudeQuota(dir, NOW + 30_000, send)).toBe(first);
    expect(asked).toEqual(['https://api.anthropic.com/api/oauth/usage']);
  });
  it('sends nothing once the sign-in has expired', async () => {
    const send = (async () => { throw new Error('must not be called'); }) as unknown as typeof fetch;
    expect(await claudeQuota(dir, NOW + 7_200_000, send)).toEqual({ fiveHour: null, week: null });
  });
});
