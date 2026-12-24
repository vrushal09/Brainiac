import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ClaimedRun } from '@brainiac/domain';
import type { HeartbeatResult, RunnerApi } from './api.js';
import { cloneDirName, defaultCommand, expandCommand, expandHome, worktreeDirName } from './adapters/command.js';
import { paradevCreateArgs, paradevEnv, parseWorkspace } from './adapters/paradev.js';
import { findAccounts, parseClaudeStatus, parseCodexStatus } from './accounts.js';
import { validateApiUrl, validateToken, type RunnerConfig } from './config.js';
import { resolveProgram, shimScript, type Exec, type SpawnDetached } from './exec.js';
import { Runner } from './runner.js';
import { detectLimit, parseStream } from './stream.js';

describe('detectLimit', () => {
  it('recognizes usage limits and their reset time', () => {
    expect(detectLimit('Claude AI usage limit reached|1760000000', 0)).toEqual({ resetAt: 1760000000000 });
    const at = detectLimit('5-hour limit reached ∙ resets 3pm', new Date(2026, 0, 1, 10).getTime());
    expect(new Date(at!.resetAt!).getHours()).toBe(15);
    expect(detectLimit("You've hit your limit", 0)).toEqual({});
    expect(detectLimit("You've hit your 5-hour limit · resets 1:10am (Asia/Kolkata)", 0)?.resetAt).toBeGreaterThan(0);
    expect(detectLimit('Error: ECONNRESET', 0)).toBeNull();
  });
});

const claim = (over: Partial<ClaimedRun['run']> = {}): ClaimedRun => ({
  run: {
    id: 'run1', issueId: 'i1', identifier: 'ENG-12', issueTitle: 'Fix login redirect', branch: 'brainiac/eng-12-fix', baseBranch: 'main',
    agent: 'claude', model: null, effort: 'high', runAsEmail: 'Dev@Example.com', attempt: 1, repoId: 'r1', repoName: 'Web', ...over,
  },
  prompt: '# ENG-12\n\n"quotes" $(rm -rf /) `x`',
  repo: { repoUrl: 'https://github.com/acme/web', setupCommand: '', testCommand: '' },
  mapping: { paradevProjectId: 'proj-1', path: null },
  issueUrl: null,
});

const config = (over: Partial<RunnerConfig> = {}): RunnerConfig => ({
  apiUrl: 'https://brainiac.example', token: 'brd_w.d.' + 'x'.repeat(30), identities: { 'dev@example.com': {} }, allowAnyUser: false, pollSeconds: 30, ...over,
});

const heartbeat = (over: Partial<HeartbeatResult['device']> = {}, stop: HeartbeatResult['stop'] = []): HeartbeatResult => ({
  device: { id: 'd', name: 'Mac mini', adapter: 'paradev', maxConcurrent: 2, paused: false, repos: {}, ...over }, stop,
});

function fakeApi(claims: (ClaimedRun | null)[], hb = heartbeat()) {
  const queue = [...claims];
  return {
    heartbeat: vi.fn(async () => hb),
    claim: vi.fn(async () => queue.shift() ?? null),
    report: vi.fn(async () => ({ status: 'running' })),
    pick: vi.fn(async () => ({})),
    messages: vi.fn(async () => ({})),
    input: vi.fn(async (): Promise<{ text: string | null }> => ({ text: null })),
  } satisfies RunnerApi;
}

function fakeExec(handler: (file: string, args: string[]) => { code: number; stdout?: string; stderr?: string }): Exec & ReturnType<typeof vi.fn> {
  return vi.fn(async (file: string, args: string[]) => ({ stdout: '', stderr: '', ...handler(file, args) })) as never;
}

const makeRunner = (api: RunnerApi, exec: Exec, cfg = config()) => new Runner({
  api, exec, spawn: vi.fn() as never, config: cfg, homeDir: '/home/dev', env: { PATH: '/bin', DEV_KEY: 'sk_live_123' }, log: () => undefined, statePath: null,
});

describe('config', () => {
  it('requires https except for localhost and a device token', () => {
    expect(validateApiUrl('https://brainiac.example/')).toBe('https://brainiac.example');
    expect(validateApiUrl('http://127.0.0.1:5101/demo-brainiac/asia-south1/api')).toBe('http://127.0.0.1:5101/demo-brainiac/asia-south1/api');
    expect(() => validateApiUrl('http://brainiac.example')).toThrow();
    expect(() => validateToken('brp_w.t.' + 'x'.repeat(30))).toThrow();
    expect(validateToken('brd_w.d.' + 'x'.repeat(30))).toMatch(/^brd_/);
  });
});

describe('paradev adapter', () => {
  it('passes the prompt as a single argument and pins the exact branch', () => {
    const args = paradevCreateArgs(claim());
    expect(args.slice(0, 3)).toEqual(['workspaces', 'create', '--local']);
    expect(args[args.indexOf('--prompt') + 1]).toBe(claim().prompt);
    expect(args[args.indexOf('--branch') + 1]).toBe('brainiac/eng-12-fix');
    expect(args).toContain('--skip-branch-prefix');
    expect(args[args.indexOf('--effort') + 1]).toBe('high');
    expect(args).not.toContain('--model');
  });
  it('needs a project mapping', () => {
    expect(() => paradevCreateArgs({ ...claim(), mapping: { paradevProjectId: null, path: null } })).toThrow(/Paradev project/);
  });
  it('passes a developer key through the environment only', () => {
    expect(paradevEnv({ identity: { paradevApiKeyEnv: 'DEV_KEY' }, env: { DEV_KEY: 'sk_live_1' } }).PARADEV_API_KEY).toBe('sk_live_1');
    expect(() => paradevEnv({ identity: { paradevApiKeyEnv: 'MISSING' }, env: {} })).toThrow(/MISSING/);
    expect(paradevEnv({ identity: null, env: { A: '1' } })).toEqual({ A: '1' });
  });
  it('reads the workspace from either JSON shape', () => {
    expect(parseWorkspace('{"id":"w1","webUrl":"https://app.paradev.com/workspaces/w1"}').id).toBe('w1');
    expect(parseWorkspace('{"workspace":{"id":"w2"}}').id).toBe('w2');
  });
});

describe('command adapter helpers', () => {
  it('expands placeholders without a shell', () => {
    expect(expandCommand(['claude', '-p', '{prompt}', '--x', '{unknown}'], { prompt: 'a "b" $(c)' })).toEqual(['claude', '-p', 'a "b" $(c)', '--x', '{unknown}']);
    expect(worktreeDirName('brainiac/eng-12-fix')).toBe('brainiac-eng-12-fix');
  });
});

describe('runner cycle', () => {
  it('claims up to capacity, starts work in Paradev and reports it running', async () => {
    const api = fakeApi([claim(), claim({ id: 'run2', identifier: 'ENG-13' }), claim({ id: 'run3' })]);
    const exec = fakeExec((file, args) => {
      if (file === 'paradev' && args[0] === 'workspaces' && args[1] === 'create') return { code: 0, stdout: JSON.stringify({ id: `ws-${args[args.indexOf('--name') + 1]?.slice(0, 6)}`, webUrl: 'https://app.paradev.com/workspaces/x' }) };
      return { code: 1 };
    });
    const runner = makeRunner(api, exec);
    await runner.tick();
    expect(api.claim).toHaveBeenCalledTimes(2); // maxConcurrent = 2
    expect([...runner.tracked.keys()]).toEqual(['run1', 'run2']);
    expect(api.report).toHaveBeenCalledWith('run1', expect.objectContaining({ status: 'running', externalId: 'ws-ENG-12', externalUrl: 'https://app.paradev.com/workspaces/x' }));
  });

  it('fails a run for a developer without an identity on this device', async () => {
    const api = fakeApi([claim({ runAsEmail: 'stranger@example.com' })]);
    const runner = makeRunner(api, fakeExec(() => ({ code: 0, stdout: '{"id":"w"}' })));
    await runner.tick();
    expect(runner.tracked.size).toBe(0);
    expect(api.report).toHaveBeenCalledWith('run1', expect.objectContaining({ status: 'failed', error: expect.stringContaining('no identity for stranger@example.com') }));
  });

  it('clones again when an earlier clone was cut off, keeping the old folder', async () => {
    const home = mkdtempSync(join(tmpdir(), 'brainiac-clone-'));
    try {
      const repos = join(home, '.brainiac-runner', 'repos');
      mkdirSync(join(repos, 'github.com-acme-web', '.git'), { recursive: true });
      const api = fakeApi([claim()], { ...heartbeat(), device: { ...heartbeat().device, adapter: 'command' } });
      const exec = fakeExec((_file, args) => {
        if (args.includes('remote.origin.url')) return { code: 1 };
        if (args[0] === 'clone') { mkdirSync(args[3]!, { recursive: true }); return { code: 0 }; }
        return { code: 2, stderr: 'stop here' };
      });
      await new Runner({ api, exec, spawn: vi.fn() as never, config: config(), homeDir: home, env: {}, log: () => undefined, statePath: null }).tick();
      expect(exec).toHaveBeenCalledWith('git', ['clone', '--', 'https://github.com/acme/web', join(repos, 'github.com-acme-web.partial')], expect.objectContaining({ timeoutMs: 3_600_000 }));
      expect(readdirSync(repos).sort()).toEqual(['github.com-acme-web', expect.stringMatching(/^github\.com-acme-web\.broken-\d+$/)]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reports adapter failures instead of crashing', async () => {
    const api = fakeApi([claim()]);
    const runner = makeRunner(api, fakeExec(() => ({ code: 2, stderr: 'project not found' })));
    await runner.tick();
    expect(api.report).toHaveBeenCalledWith('run1', expect.objectContaining({ status: 'failed', error: expect.stringContaining('project not found') }));
  });

  it('finds the pull request in the workspace and stops tracking runs Brainiac ended', async () => {
    const api = fakeApi([claim()]);
    const exec = fakeExec((file, args) => {
      if (file === 'paradev' && args[1] === 'create') return { code: 0, stdout: '{"id":"w1"}' };
      if (file === 'paradev' && args[1] === 'get') return { code: 0, stdout: '{"id":"w1","worktreePath":"/wt/w1"}' };
      if (file === 'gh') return { code: 0, stdout: '[{"url":"https://github.com/acme/web/pull/7"}]' };
      return { code: 1 };
    });
    const runner = makeRunner(api, exec);
    await runner.tick();
    await runner.tick();
    expect(exec).toHaveBeenCalledWith('gh', expect.arrayContaining(['--head', 'brainiac/eng-12-fix']), expect.objectContaining({ cwd: '/wt/w1' }));
    expect(api.report).toHaveBeenCalledWith('run1', { prUrl: 'https://github.com/acme/web/pull/7' });
    api.heartbeat.mockResolvedValueOnce(heartbeat({}, [{ runId: 'run1', status: 'canceled', cancel: true }]));
    await runner.tick();
    expect(runner.tracked.size).toBe(0);
  });

  it('does not claim while the device is paused', async () => {
    const api = fakeApi([claim()], heartbeat({ paused: true }));
    await makeRunner(api, fakeExec(() => ({ code: 1 }))).tick();
    expect(api.claim).not.toHaveBeenCalled();
  });

  it('pushes the branch of a finished command run and reports it ready; a run with no change fails', async () => {
    const api = fakeApi([]);
    const exec = fakeExec((file, args) => {
      if (file === 'gh') return { code: 0, stdout: '[]' };
      if (args.includes('rev-list')) return { code: 0, stdout: args[1] === '/changed' ? '2\n' : '0\n' };
      return { code: 0 };
    });
    const runner = makeRunner(api, exec);
    const base = { identifier: 'ENG-1', adapter: 'command', baseBranch: 'main', startedAt: 0, exitCode: 0 } as const;
    runner.tracked.set('a', { ...base, runId: 'a', branch: 'brainiac/a', worktree: '/changed', rebase: true });
    runner.tracked.set('b', { ...base, runId: 'b', branch: 'brainiac/b', worktree: '/same' });
    await runner.tick();
    expect(exec).toHaveBeenCalledWith('git', ['-C', '/changed', 'push', '--force-with-lease', '-u', 'origin', 'brainiac/a'], expect.anything());
    expect(exec).not.toHaveBeenCalledWith('git', expect.arrayContaining(['push', 'brainiac/b']), expect.anything());
    expect(api.report).toHaveBeenCalledWith('a', { status: 'review' });
    expect(api.report).toHaveBeenCalledWith('b', expect.objectContaining({ status: 'failed', error: expect.stringContaining('without making any change') }));
    expect(runner.tracked.size).toBe(0);
  });

  it('continues the agent session after a restart instead of failing the run, and gives up after the tries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brainiac-resume-'));
    try {
      const api = fakeApi([]);
      let now = 0;
      const spawn = vi.fn(async () => ({ pid: 4242, exited: new Promise<number>(() => undefined) }));
      const runner = new Runner({
        api, exec: fakeExec(() => ({ code: 0 })), spawn: spawn as never, config: config(), homeDir: dir, env: {}, log: () => undefined, statePath: null, now: () => now,
      });
      runner.tracked.set('a', {
        runId: 'a', identifier: 'ENG-1', adapter: 'command', branch: 'brainiac/a', baseBranch: 'main', startedAt: 0, chat: true, agent: 'claude',
        worktree: dir, logFile: join(dir, 'agent.log'), sessionId: 's1', exitCode: -1,
      });
      await runner.tick();
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(api.report).not.toHaveBeenCalledWith('a', expect.objectContaining({ status: 'failed' }));
      expect(runner.tracked.get('a')).toMatchObject({ pid: 4242, resumes: 1 });
      expect(runner.tracked.get('a')?.exitCode).toBeUndefined();
      // Keeps stopping (e.g. no internet): waits between tries, then reports failure.
      for (let i = 0; i < 10; i++) {
        const tracked = runner.tracked.get('a');
        if (!tracked) break;
        tracked.exitCode = 1;
        now += 600_000;
        await runner.tick();
      }
      expect(spawn).toHaveBeenCalledTimes(6);
      expect(api.report).toHaveBeenCalledWith('a', expect.objectContaining({ status: 'failed' }));
      expect(runner.tracked.has('a')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('waits out an agent usage limit and continues the session without using up the tries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brainiac-limit-'));
    try {
      const api = fakeApi([]);
      let now = 1_000_000;
      const spawn = vi.fn(async () => ({ pid: 7, exited: new Promise<number>(() => undefined) }));
      const runner = new Runner({
        api, exec: fakeExec(() => ({ code: 0 })), spawn: spawn as never, config: config(), homeDir: dir, env: {}, log: () => undefined, statePath: null, now: () => now,
      });
      runner.tracked.set('a', {
        runId: 'a', identifier: 'ENG-1', adapter: 'command', branch: 'brainiac/a', baseBranch: 'main', startedAt: 0, chat: true, agent: 'claude',
        worktree: dir, logFile: join(dir, 'agent.log'), sessionId: 's1', exitCode: 1, result: { ok: false, text: '5-hour limit reached ∙ resets 3pm' },
      });
      await runner.tick();
      expect(spawn).not.toHaveBeenCalled();
      expect(api.report).not.toHaveBeenCalledWith('a', expect.objectContaining({ status: 'failed' }));
      // Hits the limit again and again for far longer than the normal tries allow.
      for (let i = 0; i < 20; i++) {
        now += 11 * 60_000;
        await runner.tick();
        const t = runner.tracked.get('a')!;
        t.exitCode = 1;
        t.result = { ok: false, text: 'Claude AI usage limit reached|9999999999' };
      }
      expect(spawn.mock.calls.length).toBeGreaterThanOrEqual(15);
      expect(runner.tracked.has('a')).toBe(true);
      expect(runner.tracked.get('a')?.resumes ?? 0).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hands a run to the other agent once when the first is out of usage', async () => {
    const home = mkdtempSync(join(tmpdir(), 'brainiac-handover-'));
    try {
      mkdirSync(join(home, '.brainiac-runner', 'runs', 'a'), { recursive: true });
      appendFileSync(join(home, '.brainiac-runner', 'runs', 'a', 'prompt.md'), 'Fix the login');
      const api = fakeApi([]);
      const spawn = vi.fn(async () => ({ pid: 9, exited: new Promise<number>(() => undefined) }));
      const exec = fakeExec((file, args) => (file === 'where.exe' || file === '/usr/bin/env' ? { code: 0 } : args[0] === 'login' ? { code: 0, stdout: 'Logged in using ChatGPT' } : { code: 0 }));
      const runner = new Runner({ api, exec, spawn: spawn as never, config: config(), homeDir: home, env: {}, log: () => undefined, statePath: null });
      runner.tracked.set('a', {
        runId: 'a', identifier: 'ENG-1', adapter: 'command', branch: 'brainiac/a', baseBranch: 'main', startedAt: 0, chat: true, agent: 'claude',
        worktree: home, logFile: join(home, 'agent.log'), sessionId: 's1', exitCode: 1, result: { ok: false, text: "You've hit your 5-hour limit · resets 1:10am" },
      });
      await runner.tick();
      expect(spawn).toHaveBeenCalledWith('codex', expect.arrayContaining(['exec', '--output-last-message']), expect.objectContaining({ input: expect.stringContaining('Fix the login') }));
      expect(runner.tracked.get('a')).toMatchObject({ agent: 'codex', handedOver: true, chat: false });
      expect(api.report).not.toHaveBeenCalledWith('a', expect.objectContaining({ status: 'failed' }));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('hands over in the configured agent priority order when the active agent hits its usage limit', async () => {
    const home = mkdtempSync(join(tmpdir(), 'brainiac-handover-priority-'));
    try {
      mkdirSync(join(home, '.brainiac-runner', 'runs', 'p'), { recursive: true });
      appendFileSync(join(home, '.brainiac-runner', 'runs', 'p', 'prompt.md'), 'Fix the dashboard');
      const api = fakeApi([]);
      const spawn = vi.fn(async () => ({ pid: 10, exited: new Promise<number>(() => undefined) }));
      const exec = fakeExec((file, args) => {
        if (file === 'where.exe' || file === '/usr/bin/env') return { code: 0 };
        if (args[0] === 'auth') return { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'a@b.test' }) };
        if (args[0] === 'login') return { code: 0, stdout: 'Logged in using ChatGPT' };
        if (args[0] === 'usage') return { code: 0, stdout: 'Gemini\tFive Hour Limit Remaining\t80%\t2026-12-18T00:00:00Z\n' };
        return { code: 0 };
      });
      // Priority: antigravity #1, codex #2, claude #3 -> antigravity limited hands over to codex (not claude).
      const runner = new Runner({
        api, exec, spawn: spawn as never, config: config(), homeDir: home, env: {}, log: () => undefined, statePath: null,
        agentPriority: () => ['antigravity', 'codex', 'claude'],
      });
      runner.tracked.set('p', {
        runId: 'p', identifier: 'ENG-2', adapter: 'command', branch: 'brainiac/p', baseBranch: 'main', startedAt: 0, chat: true, agent: 'antigravity',
        worktree: home, logFile: join(home, 'agent.log'), sessionId: 's2', exitCode: 1, result: { ok: false, text: "You've hit your 5-hour limit" },
      });
      await runner.tick();
      expect(spawn).toHaveBeenCalledWith('codex', expect.arrayContaining(['exec', '--output-last-message']), expect.objectContaining({ input: expect.stringContaining('Fix the dashboard') }));
      expect(runner.tracked.get('p')).toMatchObject({ agent: 'codex', handedOver: true, spent: ['antigravity'] });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps a finished run tracked when Brainiac cannot be reached, and reports it on the next check-in', async () => {
    const api = fakeApi([]);
    api.report.mockRejectedValueOnce(new Error('offline'));
    const exec = fakeExec((file, args) => (file === 'gh' ? { code: 0, stdout: '[]' } : { code: 0, stdout: args.includes('rev-list') ? '1\n' : '' }));
    const runner = makeRunner(api, exec);
    runner.tracked.set('a', { runId: 'a', identifier: 'ENG-1', adapter: 'command', branch: 'brainiac/a', baseBranch: 'main', startedAt: 0, exitCode: 0, worktree: '/changed' });
    await runner.tick();
    expect(runner.tracked.has('a')).toBe(true);
    await runner.tick();
    expect(api.report).toHaveBeenLastCalledWith('a', expect.objectContaining({ status: 'review' }));
    expect(runner.tracked.has('a')).toBe(false);
  });

  it('runs the person’s own tasks without a configured identity', async () => {
    const api = fakeApi([claim({ runAsEmail: 'me@example.com', own: true })]);
    await makeRunner(api, fakeExec(() => ({ code: 0, stdout: '{"id":"w"}' }))).tick();
    expect(api.report).toHaveBeenCalledWith('run1', expect.objectContaining({ status: 'running' }));
  });

  it('asks the agent which repository a task belongs to, with no tools', async () => {
    const api = fakeApi([], { ...heartbeat(), picks: [{ issueId: 'i1', agent: 'claude', prompt: 'which?' }] });
    const exec = fakeExec(() => ({ code: 0, stdout: '{"repoId":"r1"}' }));
    await makeRunner(api, exec).tick();
    expect(exec).toHaveBeenCalledWith('claude', expect.arrayContaining(['-p', '--disallowedTools']), expect.objectContaining({ input: 'which?' }));
    expect(api.pick).toHaveBeenCalledWith('i1', '{"repoId":"r1"}');
  });
});

describe('command adapter defaults', () => {
  it('never lets the agent push, and clones into a safe folder name', () => {
    expect(defaultCommand('claude', null, 'high')).toEqual(expect.arrayContaining(['--effort', 'high', 'Bash(git push:*)']));
    expect(defaultCommand('codex', 'gpt-x', null).at(-1)).toBe('-');
    expect(cloneDirName('https://github.com/acme/web.git')).toBe('github.com-acme-web');
    expect(expandHome('~\\code', '/home/dev')).toContain('code');
  });
  it('starts an npm .cmd install through its Node script', () => {
    expect(shimScript('"%_prog%"  "%dp0%\\node_modules\\x\\bin\\x.js" %*', 'C:/npm/x.cmd')?.replace(/\\/g, '/')).toBe('C:/npm/node_modules/x/bin/x.js');
    expect(resolveProgram('git', ['status'], 'linux')).toEqual(['git', ['status']]);
  });
});

describe('signed-in accounts', () => {
  const claude = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'dev@example.com', orgName: 'Acme', subscriptionType: 'max' });

  it('reads the account from each CLI and drops signed-out ones', () => {
    expect(parseClaudeStatus(claude)).toEqual({ email: 'dev@example.com', organization: 'Acme', plan: 'max', method: 'subscription' });
    expect(parseClaudeStatus('{"loggedIn":false}')).toBeNull();
    expect(parseClaudeStatus('not json')).toBeNull();
    expect(parseCodexStatus('Logged in using ChatGPT')?.method).toBe('subscription');
    expect(parseCodexStatus('Logged in using an API key - sk-proj-***ABC')).toEqual({ email: null, organization: null, plan: null, method: 'api_key' });
    expect(parseCodexStatus('Not logged in')).toBeNull();
  });

  it('checks extra sign-in directories with their own config dir, and a new sign-in gets a new id', async () => {
    const seen: (string | undefined)[] = [];
    let email = 'dev@example.com';
    const exec: Exec = async (_file, _args, options) => {
      seen.push(options?.env?.CLAUDE_CONFIG_DIR);
      return { code: 0, stdout: claude.replace('dev@example.com', email), stderr: '' };
    };
    const deps = { exec, env: {}, homeDir: '/home/dev', dirs: { claude: ['~/.claude-work'] } };
    const first = await findAccounts(['claude'], deps);
    expect(first.map((a) => a.profile)).toEqual(['default', '.claude-work']);
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toContain('.claude-work');
    expect(new Set(first.map((a) => a.id)).size).toBe(2);
    email = 'other@example.com';
    expect((await findAccounts(['claude'], deps))[0]!.id).not.toBe(first[0]!.id);
  });
});

describe('agent chat', () => {
  const session = '11111111-2222-3333-4444-555555555555';
  const lines = (...events: object[]) => events.map((e) => `${JSON.stringify({ session_id: session, ...e })}\n`).join('');
  const says = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

  it('reads what the agent said and did, not what tools returned', () => {
    const out = parseStream(lines(
      says('Looking'), { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/w/src/a.ts', new_string: 'secret' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'file contents' }] } }, { type: 'result', result: 'Done' },
    ), '/w');
    expect(out.messages).toEqual([{ role: 'agent', text: 'Looking' }, { role: 'activity', text: 'Edit src/a.ts' }]);
    expect(out).toMatchObject({ sessionId: session, result: { ok: true, text: 'Done' } });
  });

  it('fails a run the agent gave up on, keeping its chat and worktree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brainiac-gave-up-'));
    try {
      const logFile = join(dir, 'agent.log');
      appendFileSync(logFile, lines({ type: 'result', result: 'I tried.\n**FAILED:** no access' }));
      const api = fakeApi([], heartbeat({ adapter: 'command', maxConcurrent: 1 }));
      const exec = fakeExec(() => ({ code: 0, stdout: '' }));
      const runner = new Runner({
        api, exec, spawn: vi.fn(), config: config(), homeDir: dir, env: {}, log: () => undefined, statePath: null,
        adapters: { command: { start: async () => ({ chat: true, logFile, worktree: dir, repoDir: dir, message: 'started', exited: Promise.resolve(0) }) } },
      });
      await runner.launch(claim(), 'command');
      await runner.tick();
      expect(api.report).toHaveBeenLastCalledWith('run1', { status: 'failed', error: expect.stringContaining('could not do the task: no access') });
      expect(runner.sessions.get('run1')?.failed).toBe(true);
      expect(exec).not.toHaveBeenCalledWith('git', expect.arrayContaining(['remove']), expect.anything());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends an agent that stopped early back once, and blocks the run if it still is not done', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brainiac-early-'));
    try {
      const logFile = join(dir, 'agent.log');
      appendFileSync(logFile, lines({ type: 'system', subtype: 'init', session_id: session }, { type: 'result', result: 'Half done. Still to do: the tests.' }));
      const spawn = vi.fn(async (_file: string, _args: string[], options: Parameters<SpawnDetached>[2]) => {
        appendFileSync(options.logFile, lines({ type: 'result', result: 'The tests are still missing.' }));
        return { pid: process.pid, exited: Promise.resolve(0) };
      });
      const api = fakeApi([], heartbeat({ adapter: 'command', maxConcurrent: 1 }));
      const runner = new Runner({
        api, exec: fakeExec(() => ({ code: 0, stdout: '' })), spawn, config: config(), homeDir: dir, env: {}, log: () => undefined, statePath: null,
        adapters: { command: { start: async () => ({ chat: true, logFile, worktree: dir, message: 'started', exited: Promise.resolve(0) }) } },
      });
      await runner.launch(claim(), 'command');
      await runner.tick();
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenLastCalledWith('claude', expect.arrayContaining(['--resume', session]), expect.objectContaining({ input: expect.stringContaining('acceptance criterion') }));
      await runner.tick();
      expect(api.report).toHaveBeenLastCalledWith('run1', { status: 'failed', error: expect.stringContaining('without finishing the whole task') });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('waits when the agent asks, then resumes the same session with the reply', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brainiac-chat-'));
    try {
      const logFile = join(dir, 'agent.log');
      const turns = [lines(says('QUESTION: which page?'), { type: 'result', result: 'QUESTION: which page?' }), lines({ type: 'result', result: 'Changed it\nDONE' })];
      const spawn = vi.fn(async (_file: string, _args: string[], options: Parameters<SpawnDetached>[2]) => {
        appendFileSync(options.logFile, turns.shift()!);
        return { pid: process.pid, exited: Promise.resolve(0) };
      });
      const hb = heartbeat({ adapter: 'command', maxConcurrent: 1 });
      const api = fakeApi([], hb);
      const exec = fakeExec((_f, args) => ({ code: 0, stdout: args.includes('rev-list') ? '1\n' : '' }));
      const runner = new Runner({
        api, exec, spawn, config: config(), homeDir: dir, env: {}, log: () => undefined, statePath: null,
        adapters: { command: { start: async () => ({ chat: true, logFile, worktree: dir, message: 'started', exited: spawn('claude', [], { cwd: dir, env: {}, logFile }).then((c) => c.exited) }) } },
      });
      await runner.launch(claim(), 'command');
      await runner.tick();
      expect(api.messages).toHaveBeenCalledWith('run1', { messages: [{ role: 'agent', text: 'QUESTION: which page?' }] });
      expect(api.messages).toHaveBeenLastCalledWith('run1', { messages: [], waiting: true });
      expect(runner.tracked.get('run1')?.waiting).toBe(true);
      expect(api.report).not.toHaveBeenCalledWith('run1', expect.objectContaining({ status: 'review' }));

      api.heartbeat.mockResolvedValueOnce({ ...hb, inputs: ['run1'] });
      api.input.mockResolvedValueOnce({ text: 'The settings page' });
      await runner.tick();
      expect(spawn).toHaveBeenLastCalledWith('claude', expect.arrayContaining(['--resume', session]), expect.objectContaining({ input: 'The settings page' }));
      await runner.tick();
      expect(api.report).toHaveBeenLastCalledWith('run1', { status: 'review', summary: 'Changed it' });
      expect(runner.sessions.has('run1')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
