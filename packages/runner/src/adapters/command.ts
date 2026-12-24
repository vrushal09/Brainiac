import { runnerFolder } from '../config.js';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, stat, rename, rm, writeFile, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { MAX_RUN_DOCUMENT_CHARS, MAX_RUN_DOCUMENTS, MAX_RUN_MEDIA, MAX_RUN_MEDIA_BYTES, RUN_MEDIA_FILE, type AgentKind, type ClaimedRun } from '@brainiac/domain';
import { antigravityCommand, antigravityInput, noPushEnv } from '../antigravity.js';
import type { Adapter, AdapterContext, TrackedRun } from './types.js';

export function expandHome(path: string, home: string) {
  return path === '~' ? home : /^~[\\/]/.test(path) ? join(home, path.slice(2)) : path;
}

/** Replaces {placeholders} in each argument. Arguments are passed to the program directly (no shell). */
export function expandCommand(template: readonly string[], vars: Record<string, string>): string[] {
  return template.map((arg) => arg.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? vars[name]! : match)));
}

export function worktreeDirName(branch: string) {
  return branch.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'run';
}

/** A first clone of a large repository takes far longer than any other git command. */
const CLONE_TIMEOUT_MS = 60 * 60_000;

async function git(ctx: Pick<AdapterContext, 'exec' | 'env'>, args: string[], timeoutMs = 300_000) {
  const result = await ctx.exec('git', args, { env: ctx.env, timeoutMs });
  if (result.code !== 0) throw new Error(`git ${args[0] === '-C' ? args[2] : args[0]} failed: ${(result.stderr || result.stdout).trim().slice(0, 1000)}`);
  return result.stdout;
}

/**
 * Used when the device has no `command` of its own. The prompt goes in on stdin. The agent may commit but
 * not push: the runner pushes its branch after it finishes.
 */
export function defaultCommand(agent: AgentKind, model: string | null, effort: string | null): string[] {
  if (agent === 'antigravity') return antigravityCommand(model, effort);
  if (agent === 'codex') return ['codex', 'exec', '--sandbox', 'workspace-write', ...(model ? ['--model', model] : []), '-'];
  return [
    'claude', '-p', '--permission-mode', 'acceptEdits',
    ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
    '--allowedTools', 'Read,Edit,Write,Grep,Glob,Bash(npm:*),Bash(npx:*),Bash(git:*),Bash(node:*)',
    '--disallowedTools', 'Bash(git push:*)',
  ];
}

/** Claude Code with its events on stdout, continuing `sessionId` when there is one. */
export function chatCommand(model: string | null, effort: string | null, sessionId?: string, readDir?: string, plan = false): string[] {
  const [file, print, ...rest] = defaultCommand('claude', model, effort);
  if (plan) rest.splice(rest.indexOf('--permission-mode') + 1, 1, 'plan');
  return [file!, print!, '--output-format', 'stream-json', '--verbose', ...(sessionId ? ['--resume', sessionId] : []), ...(readDir ? ['--add-dir', readDir] : []), ...rest];
}

/** Agents whose events can be followed and whose session takes replies. Codex only leaves a log. */
const hasChat = (agent: AgentKind) => agent !== 'codex';

function liveCommand(agent: AgentKind, model: string | null, effort: string | null, sessionId?: string, readDir?: string, plan = false) {
  return agent === 'antigravity' ? antigravityCommand(model, effort, sessionId, readDir, plan) : chatCommand(model, effort, sessionId, readDir, plan);
}

/** How an agent takes its prompt on stdin. */
const stdinFor = (agent: AgentKind, text: string) => (agent === 'antigravity' ? antigravityInput(text) : text);

const envFor = (agent: AgentKind, env: NodeJS.ProcessEnv) => (agent === 'antigravity' ? noPushEnv(env) : env);

/** Variables the agent process gets. BRAINIAC_MANAGED: the runner decides when the run is done, after pushing. */
function agentEnv(env: NodeJS.ProcessEnv, run: { id: string; identifier: string; branch: string; baseBranch: string }, promptFile: string): NodeJS.ProcessEnv {
  return { ...env, BRAINIAC_MANAGED: '1', BRAINIAC_RUN_ID: run.id, BRAINIAC_ISSUE: run.identifier, BRAINIAC_BRANCH: run.branch, BRAINIAC_BASE_BRANCH: run.baseBranch, BRAINIAC_PROMPT_FILE: promptFile };
}

/** Sends a reply to the run's agent session, in its worktree. */
export async function resumeAgent(run: TrackedRun, text: string, ctx: Pick<AdapterContext, 'spawn' | 'env' | 'homeDir'>, plan = false) {
  if (!run.worktree || !run.logFile || !run.sessionId || !existsSync(run.worktree)) throw new Error('This PC no longer has the run’s session. Start the agent again');
  const agent = run.agent ?? 'claude';
  const [file, ...args] = liveCommand(agent, run.model ?? null, run.effort ?? null, run.sessionId, join(runnerFolder(ctx.homeDir), 'runs', run.runId), plan);
  return ctx.spawn(file!, args, {
    cwd: run.worktree, logFile: run.logFile, input: stdinFor(agent, text),
    env: agentEnv(envFor(agent, ctx.env), { id: run.runId, identifier: run.identifier, branch: run.branch, baseBranch: run.baseBranch }, join(runnerFolder(ctx.homeDir), 'runs', run.runId, 'prompt.md')),
  });
}

const HAND_OVER = 'Another coding agent started this task in this folder and stopped before it was done. Check the state of the work (git status, git log) and finish the task from there. Do not start over. Do not push.';

/** Starts `agent` on a run another agent began, in the same worktree and with the same task. */
export async function startOtherAgent(run: TrackedRun, agent: AgentKind, ctx: Pick<AdapterContext, 'spawn' | 'env' | 'homeDir'>) {
  if (!run.worktree || !existsSync(run.worktree)) throw new Error('This PC no longer has the run’s folder. Start the agent again');
  const runDir = join(runnerFolder(ctx.homeDir), 'runs', run.runId);
  const promptFile = join(runDir, 'prompt.md');
  const task = await readFile(promptFile, 'utf8');
  const chat = hasChat(agent);
  // Its own log: a chat log is read as an event stream, which Codex does not write.
  const logFile = join(runDir, `agent-${agent}-${Date.now()}.log`);
  const lastMessageFile = chat ? undefined : join(runDir, 'last-message.md');
  if (lastMessageFile) await rm(lastMessageFile, { force: true });
  const base = chat ? liveCommand(agent, null, null, undefined, runDir) : defaultCommand(agent, null, null);
  // Codex reads the prompt from stdin, so its `-` stays last.
  const [file, ...args] = lastMessageFile ? [...base.slice(0, -1), '--output-last-message', lastMessageFile, '-'] : base;
  const child = await ctx.spawn(file!, args, {
    cwd: run.worktree, logFile, input: stdinFor(agent, `${HAND_OVER}\n\n${task}`),
    env: agentEnv(envFor(agent, ctx.env), { id: run.runId, identifier: run.identifier, branch: run.branch, baseBranch: run.baseBranch }, promptFile),
  });
  return { child, chat, logFile, lastMessageFile };
}

export function cloneDirName(repoUrl: string) {
  return worktreeDirName(repoUrl.replace(/^https:\/\//, '').replace(/\.git\/?$|\/$/, ''));
}

/** The checkout to work from: the mapped one, or a clone the runner makes and keeps itself. */
async function checkout(claim: ClaimedRun, ctx: AdapterContext): Promise<string> {
  if (claim.mapping.path) return expandHome(claim.mapping.path, ctx.homeDir);
  const url = claim.repo.repoUrl;
  if (!/^https:\/\//i.test(url)) throw new Error('Only https:// repositories can be cloned');
  const dir = join(runnerFolder(ctx.homeDir), 'repos', cloneDirName(url));
  if (existsSync(dir)) {
    if ((await ctx.exec('git', ['--git-dir', join(dir, '.git'), 'config', '--get', 'remote.origin.url'], { env: ctx.env })).code === 0) return dir;
    // A clone that was cut off. It is set aside rather than deleted.
    await rename(dir, `${dir}.broken-${Date.now()}`);
  }
  await mkdir(join(runnerFolder(ctx.homeDir), 'repos'), { recursive: true, mode: 0o700 });
  // Cloned under another name, so that a cut-off clone is never taken for a finished one.
  const partial = `${dir}.partial`;
  await rm(partial, { recursive: true, force: true });
  await git(ctx, ['clone', '--', url, partial], CLONE_TIMEOUT_MS);
  await rename(partial, dir);
  return dir;
}

/**
 * A run folder git no longer knows (Windows can leave `node_modules` behind when a worktree is removed) is in the
 * way of the next one. Installed packages are deleted; anything else is moved aside. True when there was one.
 */
async function clearLeftover(path: string) {
  if (!existsSync(path) || existsSync(join(path, '.git'))) return false;
  try {
    if ((await readdir(path)).every((name) => name === 'node_modules')) await rm(path, { recursive: true, force: true, maxRetries: 3 });
    else await rename(path, `${path}-left-${Date.now()}`);
  } catch { /* A program still has it open; the caller works around it. */ }
  return true;
}

/**
 * Git keeps one worktree per branch, so an earlier attempt's worktree (only ever one of ours) is removed, after
 * committing what it left uncommitted. True when there was one: its work may not have been pushed.
 */
async function releaseBranch(ctx: AdapterContext, repo: string, branch: string, root: string) {
  await git(ctx, ['-C', repo, 'worktree', 'prune']);
  const list = await git(ctx, ['-C', repo, 'worktree', 'list', '--porcelain']);
  let released = false;
  for (const block of list.split(/\r?\n\r?\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path || !new RegExp(`^branch refs/heads/${branch.replace(/[.]/g, '\\.')}$`, 'm').test(block)) continue;
    if (!resolve(path).startsWith(resolve(root) + sep)) continue;
    if ((await git(ctx, ['-C', path, 'status', '--porcelain'])).trim()) {
      await git(ctx, ['-C', path, 'add', '-A']);
      if ((await ctx.exec('git', ['-C', path, 'diff', '--cached', '--quiet'], { env: ctx.env })).code !== 0) {
        await git(ctx, ['-C', path, 'commit', '-m', 'Unfinished work from an earlier attempt']);
      }
    }
    try {
      await git(ctx, ['-C', repo, 'worktree', 'remove', '--force', path]);
    } catch (error) {
      // Git can let go of the worktree and still fail to delete every file in it.
      if (existsSync(join(path, '.git'))) throw error;
      await git(ctx, ['-C', repo, 'worktree', 'prune']);
    }
    await clearLeftover(path);
    released = true;
  }
  return released;
}

/** The local branch holds commits that `start` does not, and nothing on GitHub has moved past it. */
async function hasUnpushedWork(ctx: AdapterContext, repo: string, branch: string, start: string, pushed: boolean) {
  const ahead = await ctx.exec('git', ['-C', repo, 'rev-list', '--count', `${start}..refs/heads/${branch}`], { env: ctx.env });
  if (ahead.code !== 0 || !Number(ahead.stdout.trim())) return false;
  return !pushed || (await ctx.exec('git', ['-C', repo, 'merge-base', '--is-ancestor', start, `refs/heads/${branch}`], { env: ctx.env })).code === 0;
}

/**
 * Generic flow for devices without Paradev: a fresh git worktree per run, then the configured agent
 * command (e.g. Claude Code or Codex CLI) runs in it. The runner watches the process and the PR.
 */
export const commandAdapter: Adapter = {
  async start(claim: ClaimedRun, ctx) {
    const { run } = claim;
    const repo = await checkout(claim, ctx);
    const runDir = join(runnerFolder(ctx.homeDir), 'runs', run.id);
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    const root = expandHome(ctx.config.worktreesDir ?? join(runnerFolder(ctx.homeDir), 'worktrees'), ctx.homeDir);
    const folder = join(root, worktreeDirName(run.branch));

    await git(ctx, ['-C', repo, 'fetch', '--prune', 'origin']);
    const remoteBranch = (await ctx.exec('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${run.branch}`], { env: ctx.env })).code === 0;
    const released = await releaseBranch(ctx, repo, run.branch, root);
    const leftover = await clearLeftover(folder);
    // A folder that could not be cleared is left where it is, and this run gets the next free name.
    let worktree = folder;
    for (let n = 2; existsSync(worktree) && (await readdir(worktree)).length; n++) worktree = `${folder}-${n}`;
    const from = remoteBranch ? `origin/${run.branch}` : `origin/${run.baseBranch}`;
    // A retry or a follow-up continues from what was already pushed, or from an attempt that never got that far.
    const keep = (released || leftover) && await hasUnpushedWork(ctx, repo, run.branch, from, remoteBranch);
    await git(ctx, ['-C', repo, 'worktree', 'add', ...(keep ? [worktree, run.branch] : ['-B', run.branch, worktree, from])]);
    if (ctx.identity?.gitName) await git(ctx, ['-C', worktree, 'config', 'user.name', ctx.identity.gitName]);
    if (ctx.identity?.gitEmail) await git(ctx, ['-C', worktree, 'config', 'user.email', ctx.identity.gitEmail]);

    const promptFile = join(runDir, 'prompt.md');
    const prompt = await withAttachments(claim, runDir);
    await writeFile(promptFile, prompt, { mode: 0o600 });
    const logFile = join(runDir, 'agent.log');
    // Live chat needs the agent's event stream; Codex and custom commands only leave a log.
    const custom = !!ctx.config.command?.length;
    const chat = !custom && hasChat(run.agent);
    const template = custom ? ctx.config.command! : chat ? liveCommand(run.agent, run.model, run.effort, undefined, runDir) : defaultCommand(run.agent, run.model, run.effort);
    // A command without {prompt} or {promptFile} reads it from stdin.
    const stdin = !template.some((a) => a.includes('{prompt}') || a.includes('{promptFile}'));
    const [file, ...args] = expandCommand(template, {
      prompt, promptFile, worktree, branch: run.branch, baseBranch: run.baseBranch, runId: run.id,
      model: run.model ?? '', effort: run.effort ?? '', agent: run.agent,
    });
    const child = await ctx.spawn(file!, args, {
      cwd: worktree, logFile, ...(stdin ? { input: custom ? prompt : stdinFor(run.agent, prompt) } : {}),
      env: agentEnv(custom ? ctx.env : envFor(run.agent, ctx.env), run, promptFile),
    });
    return {
      worktree, repoDir: repo, logFile, ...(child.pid ? { pid: child.pid } : {}), exited: child.exited,
      message: `Started ${file} in ${worktree}`, ...(chat ? { chat } : {}),
    };
  },
};

/** Removes a finished run's worktree. Its work is committed and pushed by then. */
export async function removeWorktree(run: { repoDir?: string; worktree?: string }, ctx: Pick<AdapterContext, 'exec' | 'env'>) {
  if (!run.repoDir || !run.worktree || !existsSync(run.worktree)) return;
  if (existsSync(join(run.worktree, '.git'))) await git(ctx, ['-C', run.repoDir, 'worktree', 'remove', '--force', run.worktree]);
  await clearLeftover(run.worktree);
}

/** Puts it back from the pushed branch, to carry on a chat. */
export async function restoreWorktree(run: { repoDir?: string; worktree?: string; branch: string; baseBranch: string }, ctx: Pick<AdapterContext, 'exec' | 'env'>) {
  if (!run.repoDir || !run.worktree || existsSync(join(run.worktree, '.git'))) return;
  await clearLeftover(run.worktree);
  await git(ctx, ['-C', run.repoDir, 'fetch', '--prune', 'origin']);
  // A merged branch may be deleted on GitHub; its work is then in the base branch.
  const pushed = (await ctx.exec('git', ['-C', run.repoDir, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${run.branch}`], { env: ctx.env })).code === 0;
  await git(ctx, ['-C', run.repoDir, 'worktree', 'add', ...(pushed ? ['-B', run.branch, run.worktree, `origin/${run.branch}`] : ['--detach', run.worktree, `origin/${run.baseBranch}`])]);
}

/** Copies the task's files next to the prompt and lists them in it. */
async function withAttachments(claim: ClaimedRun, runDir: string) {
  if (!claim.attachments?.length) return claim.prompt;
  const dir = join(runDir, 'attachments');
  await mkdir(dir, { recursive: true });
  const paths: string[] = [];
  for (const [i, file] of claim.attachments.entries()) {
    const to = join(dir, `${i + 1}-${basename(file.name)}`);
    await copyFile(file.path, to);
    paths.push(`- ${to}`);
  }
  return `${claim.prompt}\n## Files attached to the task\nRead these before you start:\n${paths.join('\n')}\n`;
}

/** The Markdown files the branch adds, for the project's Documents page. */
export async function newDocuments(run: { baseBranch: string; worktree?: string }, ctx: Pick<AdapterContext, 'exec' | 'env'>) {
  if (!run.worktree) return [];
  const names = await git(ctx, ['-C', run.worktree, 'diff', '--name-only', '-z', '--diff-filter=A', `origin/${run.baseBranch}...HEAD`, '--', ':(icase)*.md']);
  const found: { path: string; content: string }[] = [];
  for (const path of names.split('\0').filter(Boolean)) {
    const content = await readFile(join(run.worktree, path), 'utf8').catch(() => '');
    if (content.trim() && content.length <= MAX_RUN_DOCUMENT_CHARS) found.push({ path, content });
    if (found.length === MAX_RUN_DOCUMENTS) break;
  }
  return found;
}

/**
 * Uploads the pictures and videos the documents point to in the worktree, and points them at the uploaded copies.
 * A link that cannot be uploaded (outside the worktree, too large, refused) stays as it was written, and `log` says why.
 */
export async function withMedia(
  documents: { path: string; content: string }[], run: { worktree?: string },
  upload: (path: string, data: string) => Promise<{ url: string }>, log: (message: string) => void = () => undefined,
) {
  if (!run.worktree || !documents.length) return documents;
  const root = await realpath(run.worktree);
  const sent = new Map<string, Promise<string | undefined>>();

  /** The file a link means. Agents write it from the document's folder, from the repository's root or in full. */
  const find = async (from: string, target: string) => {
    let name = target;
    try { name = decodeURIComponent(target); } catch { /* a literal % */ }
    for (const candidate of [resolve(root, dirname(from), name), join(root, name), resolve(root, name)]) {
      const file = await realpath(candidate).catch(() => '');
      if (file.startsWith(root + sep) && RUN_MEDIA_FILE.test(file)) return file;
    }
    return undefined;
  };

  const send = async (file: string) => {
    const path = file.slice(root.length + 1).split(sep).join('/');
    try {
      if (sent.size >= MAX_RUN_MEDIA) throw new Error(`more than ${MAX_RUN_MEDIA} files`);
      if ((await stat(file)).size > MAX_RUN_MEDIA_BYTES) throw new Error('the file is too large');
      return (await upload(path, (await readFile(file)).toString('base64'))).url;
    } catch (e) {
      log(`${path} was not uploaded (${e instanceof Error ? e.message : String(e)})`);
      return undefined;
    }
  };

  /** The uploaded copy's address, or undefined to leave the link alone. */
  const place = async (from: string, target: string) => {
    // A web address, a data: link or an anchor. One letter before the colon is a Windows drive.
    if (/^[a-z][a-z0-9+.-]+:|^\/\/|^#/i.test(target)) return undefined;
    const file = await find(from, target);
    if (!file) {
      if (RUN_MEDIA_FILE.test(target)) log(`${target} in ${from} is not a file of the branch`);
      return undefined;
    }
    let url = sent.get(file);
    if (!url) sent.set(file, url = send(file));
    return url;
  };

  // [text](target), <img src="target">, and the "[id]: target" line of a reference link.
  const forms: { pattern: RegExp; write: (match: RegExpMatchArray, from: string) => Promise<string | undefined> }[] = [
    {
      pattern: /!?\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\s*\)/g,
      write: async ([, label, angled, plain], from) => {
        const url = await place(from, (angled ?? plain)!);
        return url && `![${label}](${url})`;
      },
    },
    {
      // The Documents page shows no HTML, so the tag becomes a Markdown picture.
      pattern: /<(?:img|video|source)\b[^>]*?\ssrc\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)')[^>]*>(?:\s*<\/video>)?/gi,
      write: async ([tag, double, single], from) => {
        const url = await place(from, (double ?? single)!);
        return url && `![${/\salt\s*=\s*["']([^"'\]\n]*)/i.exec(tag!)?.[1] ?? ''}](${url})`;
      },
    },
    {
      pattern: /^( {0,3}\[[^\]\n]+\]:[ \t]*)(?:<([^>\n]+)>|(\S+))/gm,
      write: async ([, lead, angled, plain], from) => {
        const url = await place(from, (angled ?? plain)!);
        return url && `${lead}${url}`;
      },
    },
  ];

  const out: typeof documents = [];
  for (const doc of documents) {
    let content = doc.content;
    for (const form of forms) {
      for (const match of [...content.matchAll(form.pattern)]) {
        const written = await form.write(match, doc.path);
        if (written) content = content.replace(match[0], () => written);
      }
    }
    out.push({ ...doc, content });
  }
  return out;
}

export class NoChange extends Error {
  constructor() { super('The agent finished without making any change'); }
}

/** Commits anything left over and pushes the run's branch. Throws when the agent changed nothing. */
export async function publishBranch(
  run: { identifier: string; branch: string; baseBranch: string; worktree?: string; rebase?: boolean },
  ctx: Pick<AdapterContext, 'exec' | 'env'>,
) {
  if (!run.worktree) throw new Error('The run has no worktree to push');
  if (run.branch === run.baseBranch) throw new Error('The run branch is the base branch; not pushing');
  const at = (args: string[]) => git(ctx, ['-C', run.worktree!, ...args]);
  if ((await at(['status', '--porcelain'])).trim()) {
    await at(['add', '-A']);
    // `status` can list files whose only difference is line endings; commit just when something is staged.
    if ((await ctx.exec('git', ['-C', run.worktree, 'diff', '--cached', '--quiet'], { env: ctx.env })).code !== 0) {
      await at(['commit', '-m', `${run.identifier}: agent changes`]);
    }
  }
  if (!Number((await at(['rev-list', '--count', `origin/${run.baseBranch}..HEAD`])).trim())) {
    throw new NoChange();
  }
  await at(['push', ...(run.rebase ? ['--force-with-lease'] : []), '-u', 'origin', run.branch]);
}
