/** Finds the signed-in Claude Code on this PC and runs one turn of a session with it. */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { AGENT_EFFORTS, type DesktopMessage, type DesktopPermission, type DesktopSend } from '@brainiac/domain';
import { messagesOf, type Entry } from './sessions.js';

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
    // The Claude desktop app keeps its copy at claude-code/<version>/[<build>/]claude.
    ...dirsIn(desktop).flatMap((v) => [join(v, exe), ...dirsIn(v).map((b) => join(b, exe))]),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

const PERMISSION_ARGS: Record<DesktopPermission, string[]> = {
  plan: ['--permission-mode', 'plan'],
  edit: ['--permission-mode', 'acceptEdits'],
  full: ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash'],
};

const MODEL = /^claude-[a-z0-9-]{1,60}$/;

export function claudeArgs(input: Pick<DesktopSend, 'sessionId' | 'model' | 'effort' | 'permission'>): string[] {
  return [
    '-p', '--output-format', 'stream-json', '--verbose',
    ...PERMISSION_ARGS[input.permission],
    ...(input.model && MODEL.test(input.model) ? ['--model', input.model] : []),
    ...(input.effort && AGENT_EFFORTS.includes(input.effort) ? ['--effort', input.effort] : []),
    ...(input.sessionId ? ['--resume', input.sessionId] : []),
  ];
}

export function childEnv(env: NodeJS.ProcessEnv, configDir: string | null): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.ANTHROPIC_API_KEY; // billing must not silently move from the subscription to an API key
  delete next.CLAUDECODE; // set when the app itself was started from inside a Claude Code session
  delete next.CLAUDE_CODE_ENTRYPOINT;
  if (configDir) next.CLAUDE_CONFIG_DIR = configDir;
  return next;
}

export interface Turn { stop(): void }

export function runTurn(options: {
  binary: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; prompt: string;
  onMessage: (message: DesktopMessage) => void;
  onDone: (result: { sessionId: string | null; error: string | null }) => void;
}): Turn {
  const child = spawn(options.binary, options.args, { cwd: options.cwd, env: options.env, windowsHide: true });
  let sessionId: string | null = null;
  let error: string | null = null;
  let stderr = '';
  let stopped = false;
  let finished = false;
  let answered = false;

  createInterface({ input: child.stdout }).on('line', (line) => {
    let event: Entry & { session_id?: string; is_error?: boolean; result?: string };
    try { event = JSON.parse(line) as typeof event; } catch { return; }
    if (event.session_id) sessionId = event.session_id;
    if (event.type === 'result') {
      answered = true;
      if (event.is_error) error = event.result || 'Claude returned an error';
    } else if (event.type === 'assistant') messagesOf(event).forEach(options.onMessage);
  });
  child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2000); });

  const finish = (code: number | null, spawnError?: string) => {
    if (finished) return;
    finished = true;
    const failed = spawnError ?? (stopped ? null : error ?? (answered && code === 0 ? null : stderr.trim() || `Claude stopped (exit ${code})`));
    options.onDone({ sessionId, error: failed });
  };
  child.on('error', (e) => finish(null, `Could not start Claude: ${e.message}`));
  child.on('close', (code) => finish(code));
  child.stdin.on('error', () => {}); // the child may exit before reading; `close` reports why
  child.stdin.end(options.prompt); // stdin, so long prompts never hit the command-line limit

  return { stop: () => { stopped = true; child.kill(); } };
}
