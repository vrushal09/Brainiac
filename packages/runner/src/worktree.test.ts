import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { commandAdapter, publishBranch, removeWorktree, restoreWorktree } from './adapters/command.js';
import { exec } from './exec.js';

const root = mkdtempSync(join(tmpdir(), 'yg-worktree-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe('a finished run’s worktree', () => {
  it('is removed after the push, leaves the checkout alone, and comes back for a reply', async () => {
    const origin = join(root, 'origin.git');
    const checkout = join(root, 'checkout');
    const worktree = join(root, 'run');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'ignore' });
    execFileSync('git', ['clone', origin, checkout], { stdio: 'ignore' });
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.test']]) git(checkout, 'config', key!, value!);
    writeFileSync(join(checkout, 'a.txt'), 'a');
    git(checkout, 'add', '-A');
    git(checkout, 'commit', '-m', 'first');
    git(checkout, 'push', 'origin', 'main');
    git(checkout, 'worktree', 'add', '-B', 'yg/task', worktree, 'origin/main');
    writeFileSync(join(checkout, 'mine.txt'), 'not committed');
    writeFileSync(join(worktree, 'b.txt'), 'b');

    const run = { identifier: 'A-1', branch: 'yg/task', baseBranch: 'main', worktree, repoDir: checkout };
    const ctx = { exec, env: process.env };
    await publishBranch(run, ctx);
    await removeWorktree(run, ctx);
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(join(checkout, 'mine.txt'))).toBe(true);
    expect(git(origin, 'log', '--oneline', 'yg/task')).toContain('agent changes');

    await restoreWorktree(run, ctx);
    expect(existsSync(join(worktree, 'b.txt'))).toBe(true);
  }, 60_000);
});

describe('running a task again', () => {
  it('keeps what a stopped attempt never pushed, committed or not', async () => {
    const origin = join(root, 'again.git');
    const checkout = join(root, 'again');
    const home = join(root, 'home');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'ignore' });
    execFileSync('git', ['clone', origin, checkout], { stdio: 'ignore' });
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.test']]) git(checkout, 'config', key!, value!);
    writeFileSync(join(checkout, 'a.txt'), 'a');
    git(checkout, 'add', '-A');
    git(checkout, 'commit', '-m', 'first');
    git(checkout, 'push', 'origin', 'main');

    const claim = {
      run: { id: 'r1', identifier: 'A-2', branch: 'yg/again', baseBranch: 'main', agent: 'claude' as const, model: null, effort: null },
      prompt: 'task', repo: { repoUrl: 'https://github.com/acme/web' }, mapping: { path: checkout },
    } as unknown as Parameters<typeof commandAdapter.start>[0];
    const ctx = { exec, env: process.env, homeDir: home, identity: null, config: {} as never, spawn: async () => ({ pid: 1, exited: Promise.resolve(1) }) };
    const first = await commandAdapter.start(claim, ctx);
    writeFileSync(join(first.worktree!, 'committed.txt'), '1');
    git(first.worktree!, 'add', '-A');
    git(first.worktree!, 'commit', '-m', 'half done');
    writeFileSync(join(first.worktree!, 'loose.txt'), '2');

    const second = await commandAdapter.start(claim, ctx);
    expect(existsSync(join(second.worktree!, 'committed.txt'))).toBe(true);
    expect(existsSync(join(second.worktree!, 'loose.txt'))).toBe(true);
  }, 60_000);
});
