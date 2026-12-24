import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { commandAdapter, newDocuments, withMedia, publishBranch, removeWorktree, restoreWorktree } from './adapters/command.js';
import { exec } from './exec.js';

const root = mkdtempSync(join(tmpdir(), 'brainiac-worktree-'));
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
    git(checkout, 'worktree', 'add', '-B', 'brainiac/task', worktree, 'origin/main');
    writeFileSync(join(checkout, 'mine.txt'), 'not committed');
    writeFileSync(join(worktree, 'b.txt'), 'b');
    writeFileSync(join(worktree, 'Plan.MD'), '# Plan');

    const run = { identifier: 'A-1', branch: 'brainiac/task', baseBranch: 'main', worktree, repoDir: checkout };
    const ctx = { exec, env: process.env };
    await publishBranch(run, ctx);
    expect(await newDocuments(run, ctx)).toEqual([{ path: 'Plan.MD', content: '# Plan' }]);
    writeFileSync(join(worktree, 'shot.png'), 'png');
    writeFileSync(join(root, 'outside.png'), 'png');
    const shown = await withMedia([{ path: 'Plan.MD', content: '![a](shot.png) [clip](./shot.png) ![x](../outside.png) ![w](https://x.test/a.png)' }], run, async (path) => ({ url: `/u/${path}` }));
    expect(shown[0]!.content).toBe('![a](/u/shot.png) ![clip](/u/shot.png) ![x](../outside.png) ![w](https://x.test/a.png)');
    // The other ways agents write a picture: from the repository root, with spaces, as HTML, by reference.
    mkdirSync(join(worktree, 'docs', 'media'), { recursive: true });
    writeFileSync(join(worktree, 'docs', 'media', 'a.png'), 'png');
    writeFileSync(join(worktree, 'docs', 'media', 'my shot.png'), 'png');
    const full = join(worktree, 'docs', 'media', 'a.png').replaceAll('\\', '/');
    const written = [
      '![root](docs/media/a.png)', `![full](${full})`, '![spaces](<media/my shot.png>)', '![escaped](media/my%20shot.png)',
      '<img src="media/a.png" alt="html" width="300">', '![ref][one]', '', '[one]: media/a.png "Title"',
    ].join('\n');
    const rewritten = await withMedia([{ path: 'docs/report.md', content: written }], run, async (path) => ({ url: `/u/${encodeURIComponent(path)}` }));
    const a = '/u/docs%2Fmedia%2Fa.png';
    const spaced = '/u/docs%2Fmedia%2Fmy%20shot.png';
    expect(rewritten[0]!.content).toBe([
      `![root](${a})`, `![full](${a})`, `![spaces](${spaced})`, `![escaped](${spaced})`,
      `![html](${a})`, '![ref][one]', '', `[one]: ${a} "Title"`,
    ].join('\n'));
    // A refused upload is logged and the link is left as written.
    const logged: string[] = [];
    const refused = await withMedia([{ path: 'docs/report.md', content: '![a](media/a.png)' }], run, async () => { throw new Error('Run not found'); }, (m) => logged.push(m));
    expect(refused[0]!.content).toBe('![a](media/a.png)');
    expect(logged).toEqual(['docs/media/a.png was not uploaded (Run not found)']);
    rmSync(join(worktree, 'docs'), { recursive: true, force: true });
    await removeWorktree(run, ctx);
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(join(checkout, 'mine.txt'))).toBe(true);
    expect(git(origin, 'log', '--oneline', 'brainiac/task')).toContain('agent changes');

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
      run: { id: 'r1', identifier: 'A-2', branch: 'brainiac/again', baseBranch: 'main', agent: 'claude' as const, model: null, effort: null },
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

    // Git let go of the folder but Windows left the installed packages in it; the commits are still unpushed.
    git(checkout, 'worktree', 'remove', '--force', second.worktree!);
    mkdirSync(join(second.worktree!, 'node_modules'), { recursive: true });
    writeFileSync(join(second.worktree!, 'node_modules', 'x.js'), 'x');
    const third = await commandAdapter.start(claim, ctx);
    expect(third.worktree).toBe(second.worktree);
    expect(existsSync(join(third.worktree!, 'committed.txt'))).toBe(true);
    expect(existsSync(join(third.worktree!, 'node_modules'))).toBe(false);
  }, 60_000);
});
