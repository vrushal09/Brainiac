import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface ExecResult { code: number; stdout: string; stderr: string }
export interface ExecOptions { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string }

/** The Node script an npm `.cmd` shim starts, or null. */
export function shimScript(shim: string, shimPath: string): string | null {
  const m = /"%(?:dp0|~dp0)%?\\([^"]+\.(?:c|m)?js)"/i.exec(shim);
  return m ? join(dirname(shimPath), ...m[1]!.split('\\')) : null;
}

/**
 * On Windows, npm installs CLIs such as codex as `.cmd` files, which only a shell can start. Running their
 * script with Node instead keeps every argument out of cmd.exe.
 */
export function resolveProgram(file: string, args: string[], platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform !== 'win32' || /[\\/]/.test(file) || file.endsWith('.exe')) return [file, args];
  let found: string[];
  try { found = execFileSync('where.exe', [file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).split(/\r?\n/).filter(Boolean); } catch { return [file, args]; }
  if (found.some((p) => /\.exe$/i.test(p))) return [file, args];
  const shim = found.find((p) => /\.cmd$/i.test(p));
  // npm's own shims name their script through a variable, so it is found beside them.
  if (shim && (file === 'npm' || file === 'npx')) {
    const cli = join(dirname(shim), 'node_modules', 'npm', 'bin', `${file}-cli.js`);
    if (existsSync(cli)) return [process.execPath, [cli, ...args]];
  }
  const script = shim ? shimScript(readFileSync(shim, 'utf8'), shim) : null;
  return script && existsSync(script) ? [process.execPath, [script, ...args]] : [file, args];
}

/** Inside the desktop app `process.execPath` is Electron, which only acts as Node when told to. */
const asNode = (file: string, env: NodeJS.ProcessEnv) => (file === process.execPath && process.versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env);

/** Runs a program without a shell (arguments are never interpreted), capturing output. */
export type Exec = (file: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

export const exec: Exec = (name, given, options = {}) => new Promise((resolve) => {
  const [file, args] = resolveProgram(name, given);
  const child = execFile(file, args, {
    cwd: options.cwd, env: asNode(file, options.env ?? process.env), timeout: options.timeoutMs ?? 120_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  }, (error, stdout, stderr) => {
    const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
    resolve({ code, stdout: String(stdout), stderr: String(stderr) || (error && code !== 0 && !stderr ? error.message : '') });
  });
  child.stdin?.on('error', () => undefined); // the program may exit before reading
  child.stdin?.end(options.input ?? '');
});

export interface Spawned { pid: number | undefined; exited: Promise<number> }
export type SpawnDetached = (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; logFile: string; input?: string; group?: boolean }) => Promise<Spawned>;

export const spawnLogged: SpawnDetached = async (name, given, options) => {
  const [file, args] = resolveProgram(name, given);
  const { open } = await import('node:fs/promises');
  const log = await open(options.logFile, 'a', 0o600);
  const child = spawn(file, args, { cwd: options.cwd, env: asNode(file, options.env ?? process.env), stdio: [options.input === undefined ? 'ignore' : 'pipe', log.fd, log.fd], windowsHide: true, detached: !!options.group && process.platform !== 'win32' });
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(options.input);
  const exited = new Promise<number>((resolve) => {
    child.on('error', () => resolve(127));
    child.on('exit', (code) => resolve(code ?? 1));
  }).finally(() => log.close());
  return { pid: child.pid, exited };
};

/** Ends a program started with `group`, together with everything it started. */
export function killTree(pid: number) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid);
  } catch { /* already gone */ }
}

export async function which(exec: Exec, program: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const [file, args] = platform === 'win32' ? ['where.exe', [program]] : ['/usr/bin/env', ['which', program]];
  return (await exec(file as string, args as string[], { timeoutMs: 5000 })).code === 0;
}
