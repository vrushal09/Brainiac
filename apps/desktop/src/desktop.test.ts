import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { childEnv, claudeArgs } from './claude.js';
import { CODEX_COMPLETE_ARGS, completeWithCodex, connectProvider, providerStatus, type ProviderDeps } from './providers.js';
import { listSessions, messagesOf, readTranscript } from './sessions.js';

const ID = '11111111-2222-3333-4444-555555555555';
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brainiac-desktop-'));
  await mkdir(join(dir, 'projects', 'p'), { recursive: true });
  const lines = [
    { type: 'user', cwd: 'D:\\work', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', cwd: 'D:\\work', message: { content: 'Fix the login bug' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }] } },
  ];
  await writeFile(join(dir, 'projects', 'p', `${ID}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n{"half`);
});

afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe('sessions', () => {
  it('lists a session by its first typed message and reads it', async () => {
    expect(await listSessions(dir)).toMatchObject([{ id: ID, folder: 'D:\\work', title: 'Fix the login bug' }]);
    expect(await readTranscript(dir, ID)).toEqual([
      { role: 'user', text: 'Fix the login bug' }, { role: 'assistant', text: 'Looking.' }, { role: 'tool', text: 'Read: a.ts' },
    ]);
  });
  it('refuses ids that are not session ids and skips side chains', async () => {
    expect(await readTranscript(dir, '../../secret')).toEqual([]);
    expect(messagesOf({ type: 'assistant', isSidechain: true, message: { content: 'x' } })).toEqual([]);
  });
});

describe('claude', () => {
  it('builds arguments and drops values it does not know', () => {
    const args = claudeArgs({ sessionId: ID, model: '--dangerously-skip-permissions', effort: null, permission: 'plan' });
    expect(args).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan', '--resume', ID]);
  });
  it('never passes an API key on', () => {
    expect(childEnv({ ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1' }, 'x')).toEqual({ CLAUDE_CONFIG_DIR: 'x' });
  });
});

describe('providers', () => {
  const signedIn = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'a@b.test' });
  const deps = (outputs: string[], ran: string[][] = []): ProviderDeps => ({
    find: () => 'bin',
    exec: async (_, args) => { ran.push(args); return { code: 0, stdout: args.includes('status') ? outputs.shift() ?? '' : '', stderr: '' }; },
  });

  it('does not sign in again when already connected', async () => {
    const ran: string[][] = [];
    await connectProvider('claude', deps([signedIn], ran));
    expect(ran).toEqual([['auth', 'status']]);
  });
  it('signs in when needed, and fails if that does not connect', async () => {
    const ran: string[][] = [];
    await connectProvider('codex', deps(['Not logged in', 'Logged in using ChatGPT'], ran));
    expect(ran).toContainEqual(['login']);
    await expect(connectProvider('codex', deps(['Not logged in', 'Not logged in']))).rejects.toThrow('codex login');
  });
  it('reports a CLI that is not installed', async () => {
    const missing: ProviderDeps = { find: () => null, exec: deps([]).exec };
    expect(await providerStatus('codex', missing)).toMatchObject({ installed: false, connected: false });
  });
  it('answers a one-shot prompt with Codex, read only, prompt on stdin', async () => {
    const calls: { args: string[]; input?: string }[] = [];
    const codex: ProviderDeps = { find: () => 'codex', exec: async (_, args, o) => { calls.push({ args, input: o?.input }); return { code: 0, stdout: ' answer \n', stderr: '' }; } };
    expect(await completeWithCodex('hi', tmpdir(), codex)).toBe('answer');
    expect(calls[0]).toMatchObject({ args: CODEX_COMPLETE_ARGS, input: 'hi' });
    expect(CODEX_COMPLETE_ARGS).toContain('read-only');
    const failing: ProviderDeps = { find: () => 'codex', exec: async () => ({ code: 1, stdout: '', stderr: 'boom' }) };
    await expect(completeWithCodex('hi', tmpdir(), failing)).rejects.toThrow('boom');
    await expect(completeWithCodex('hi', tmpdir(), { ...codex, find: () => null })).rejects.toThrow('not found');
  });
});
