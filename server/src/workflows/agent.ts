/** Runs one workflow task with Claude Code on this PC (`claude -p`), the way the desktop AI page does. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface AgentJob {
  prompt: string; dir: string; allowCommands: boolean; timeoutMs: number;
  /** Another folder the agent may write in, besides `dir`. */
  addDir?: string;
  /** Secrets and dependency locations, added to the agent's environment. */
  env?: Record<string, string>;
}
export type AgentRunner = (job: AgentJob) => Promise<string>;

const dirsIn = (dir: string) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name)).sort().reverse(); }
  catch { return []; }
};

export function findClaude(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  if (env.CLAUDE_BIN && existsSync(env.CLAUDE_BIN)) return env.CLAUDE_BIN;
  const desktop = process.platform === 'win32' ? join(env.APPDATA ?? '', 'Claude', 'claude-code') : join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
  const candidates = [
    ...(env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, exe)),
    join(home, '.local', 'bin', exe),
    ...dirsIn(desktop).flatMap((v) => [join(v, exe), ...dirsIn(v).map((b) => join(b, exe))]),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

export function claudeArgs(allowCommands: boolean, addDir?: string): string[] {
  const tools = ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'WebSearch', 'WebFetch', ...(allowCommands ? ['Bash'] : [])];
  return ['-p', '--output-format', 'json', ...(addDir ? ['--add-dir', addDir] : []), '--permission-mode', 'acceptEdits', '--allowedTools', tools.join(',')];
}

/** Stops the agent and what it started. On Windows `kill` ends only the agent, and its commands would keep the folder open. */
export function stopAgent(child: ChildProcess) {
  if (process.platform !== 'win32' || !child.pid) return void child.kill();
  spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
}

/** Billing must stay on the person's own Claude sign-in, and a nested Claude Code must not think it is inside another. */
export function childEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const next = { ...env, ...extra };
  delete next.ANTHROPIC_API_KEY;
  delete next.CLAUDECODE;
  delete next.CLAUDE_CODE_ENTRYPOINT;
  return next;
}

export const claudeRunner: AgentRunner = (job) => new Promise((resolve, reject) => {
  const binary = findClaude();
  if (!binary) return reject(new Error('Claude Code was not found on this PC. Install it and sign in, then try again.'));
  const child = spawn(binary, claudeArgs(job.allowCommands, job.addDir), { cwd: job.dir, env: childEnv(process.env, job.env), windowsHide: true });
  let out = '';
  let err = '';
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stopAgent(child); }, job.timeoutMs);
  child.stdout.on('data', (c: Buffer) => { out = (out + c.toString()).slice(-2_000_000); });
  child.stderr.on('data', (c: Buffer) => { err = (err + c.toString()).slice(-2000); });
  child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not start Claude Code: ${e.message}`)); });
  child.on('close', (code) => {
    clearTimeout(timer);
    if (timedOut) return reject(new Error(`The task took longer than ${Math.round(job.timeoutMs / 60_000)} minutes and was stopped`));
    type Answer = { result?: string; is_error?: boolean };
    let result = null as Answer | null;
    try { result = JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '') as Answer; } catch { /* reported below */ }
    if (!result) return reject(new Error(err.trim() || `Claude Code stopped without an answer (exit ${code})`));
    if (result.is_error) return reject(new Error(String(result.result || 'Claude Code reported an error').slice(0, 500)));
    resolve(String(result.result ?? ''));
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(job.prompt); // stdin, so a long task never hits the command-line limit
});

let current: AgentRunner = claudeRunner;
export const agentRunner = (): AgentRunner => current;
/** Tests only. */
export const setAgentRunner = (runner: AgentRunner | null) => { current = runner ?? claudeRunner; };
/** True when a test has put its own runner in place, so Claude Code need not be installed. */
export const customRunner = () => current !== claudeRunner;
