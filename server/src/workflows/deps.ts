/**
 * Installs a workflow's dependencies into a folder of its own, on the PC that runs it, and says how to find them.
 * Installs run without a shell script from the package (`--ignore-scripts`, wheels only) and the names are checked
 * by `parsePackage`, so a package list cannot become a command.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { dataDir } from '@brainiac/localdb/admin';
import { parsePackage } from '@brainiac/domain';

export interface Installed { path: string[]; env: Record<string, string> }
export type Installer = (command: string, args: string[], cwd: string) => Promise<void>;

const run: Installer = (command, args, cwd) => new Promise((resolve, reject) => {
  // npm is a .cmd on Windows, which only starts through a shell; every argument was validated first.
  const child = spawn(command, args, { cwd, windowsHide: true, shell: process.platform === 'win32' && command === 'npm' });
  let err = '';
  const timer = setTimeout(() => { child.kill(); reject(new Error('Installing the dependencies took longer than 10 minutes')); }, 600_000);
  child.stderr.on('data', (c: Buffer) => { err = (err + c.toString()).slice(-600); });
  child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not run ${command}: ${e.message}. Is it installed on this PC?`)); });
  child.on('close', (code) => {
    clearTimeout(timer);
    if (code === 0) resolve();
    else reject(new Error(`Installing with ${command} failed: ${err.trim() || `exit ${code}`}`));
  });
});

let installer: Installer = run;
/** Tests only. */
export const setInstaller = (next: Installer | null) => { installer = next ?? run; };

export const depsDir = (ws: string, id: string) => join(dataDir(), 'workflow-deps', ws, id);

/** Installs what is missing (a list that was installed before is not installed again) and returns what the agent needs on its path. */
export async function installPackages(ws: string, id: string, packages: readonly string[]): Promise<Installed> {
  const dir = depsDir(ws, id);
  const parsed = packages.map((p) => parsePackage(p));
  const bad = parsed.find((p) => 'error' in p);
  if (bad && 'error' in bad) throw new Error(bad.error);
  const npm = parsed.flatMap((p) => ('manager' in p && p.manager === 'npm' ? [p.spec] : []));
  const pip = parsed.flatMap((p) => ('manager' in p && p.manager === 'pip' ? [p.spec] : []));
  mkdirSync(dir, { recursive: true });
  const marker = join(dir, 'installed.json');
  const hash = createHash('sha256').update(JSON.stringify([npm, pip])).digest('hex');
  const done = existsSync(marker) && (JSON.parse(readFileSync(marker, 'utf8')) as { hash?: string }).hash === hash;
  if (!done) {
    if (npm.length) {
      if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{"private":true}');
      await installer('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', ...npm], dir);
    }
    if (pip.length) await installer(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'pip', 'install', '--only-binary=:all:', '--disable-pip-version-check', '--target', join(dir, 'py'), ...pip], dir);
    writeFileSync(marker, JSON.stringify({ hash }));
  }
  return {
    path: npm.length ? [join(dir, 'node_modules', '.bin')] : [],
    env: { ...(npm.length ? { NODE_PATH: join(dir, 'node_modules') } : {}), ...(pip.length ? { PYTHONPATH: join(dir, 'py') } : {}) },
  };
}

export const pathWith = (extra: readonly string[], current = process.env.PATH ?? '') => [...extra, current].filter(Boolean).join(delimiter);
