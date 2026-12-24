/** First-run setup: saves the chosen mode, and checks and runs the cloud setup steps. Only the fixed commands run. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  firebaseWebSchema, forProject, imagekitSchema, modeFileSchema, SETUP_STEPS, teamKey,
  connectedSchema, type Connection, type ModeFile, type SetupInput, type SetupResult, type SetupStatus, type SetupStepId,
} from '@brainiac/domain';
import { dataDir } from '@brainiac/localdb/admin';
import { cloudConfig, cloudFromEnv, needsChoice } from '@brainiac/server';
import { exec } from '../../../packages/runner/src/exec.js';

const file = () => join(dataDir(), 'mode.json');
const saved = () => readFile(file(), 'utf8').then((t) => modeFileSchema.parse(JSON.parse(t))).catch(() => null);
const write = async (choice: ModeFile) => {
  await mkdir(dataDir(), { recursive: true });
  await writeFile(file(), JSON.stringify(choice, null, 2), { mode: 0o600 });
};

export async function setupStatus(): Promise<SetupStatus> {
  const choice = await saved();
  // A PC already set up by hand, or that used the cloud before this screen existed, counts as connected.
  const needed = needsChoice();
  const firebase = needed ? null : cloudConfig().firebase;
  return {
    needed,
    mode: needed ? null : firebase ? 'cloud' : 'local',
    previous: choice?.mode === 'ask' ? choice.previous?.mode ?? null : null,
    key: firebase ? teamKey(firebase.web) : null,
    canDisconnect: !needed && !cloudFromEnv(),
    canRun: process.platform === 'win32',
  };
}

export async function saveSetup(input: unknown): Promise<SetupStatus> {
  await write(connectedSchema.parse(input));
  return setupStatus();
}

/**
 * Back to the first screen. Databases and files stay. Another project would start team.db over, so a copy of it is
 * kept first, with anything not yet uploaded.
 */
export async function disconnect() {
  const choice = await saved();
  const running = cloudConfig().firebase;
  const previous: Connection = choice && choice.mode !== 'ask' ? choice : running ? { mode: 'cloud', firebase: running.web } : { mode: 'local' };
  const team = join(dataDir(), 'team.db');
  if (existsSync(team)) {
    await mkdir(join(dataDir(), 'backups'), { recursive: true });
    const db = new DatabaseSync(team);
    try {
      db.prepare('VACUUM INTO ?').run(join(dataDir(), 'backups', `team-${Date.now()}.db`));
    } finally {
      db.close();
    }
  }
  await write({ mode: 'ask', previous });
  await rm(join(dataDir(), 'team-session.json'), { force: true });
}

export async function reconnect() {
  const choice = await saved();
  if (choice?.mode !== 'ask' || !choice.previous) throw new Error('There is nothing to go back to');
  await write(choice.previous);
}

/** Programs installed a moment ago are only on the PATH that new processes are given, so read it again. */
async function refreshPath() {
  if (process.platform !== 'win32') return;
  const out = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"]);
  if (out.code !== 0) return;
  const parts = [...(process.env.PATH ?? '').split(';'), ...out.stdout.trim().split(';'), join(process.env.APPDATA ?? '', 'npm')];
  process.env.PATH = [...new Set(parts.filter(Boolean))].join(';');
}

/** Runs one of the fixed command lines and returns what it printed. */
function shellOutput(command: string): Promise<{ code: number; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, { shell: true, windowsHide: true, timeout: 60_000 });
    let output = '';
    child.stdout.on('data', (d: Buffer) => { output += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { output += d.toString(); });
    child.on('error', (e) => done({ code: 1, output: e.message }));
    child.on('close', (code) => done({ code: code ?? 1, output }));
  });
}

/**
 * In its own window, so the person can answer prompts and read errors; it stays open when the command fails.
 * `start` loses the exit code, so a script writes it to a file.
 */
async function inWindow(command: string, cwd: string): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), 'brainiac-setup-'));
  try {
    await writeFile(join(dir, 'run.cmd'), [
      '@echo off', `cd /d "${cwd}"`, `echo ^> ${command.replace(/[<>&|^]/g, '^$&')}`, `call ${command}`,
      '>"%~dp0code.txt" echo %errorlevel%', 'findstr /x /c:"0" "%~dp0code.txt" >nul || pause', '',
    ].join('\r\n'));
    await new Promise<void>((done) => {
      const child = spawn('cmd.exe', ['/d', '/c', 'start', '"Brainiac setup"', '/wait', 'cmd', '/d', '/c', '.\\run.cmd'], { cwd: dir, windowsVerbatimArguments: true });
      child.on('error', () => done());
      child.on('close', () => done());
    });
    return (await readFile(join(dir, 'code.txt'), 'utf8').catch(() => '')).trim() === '0';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const pass = (message: string): SetupResult => ({ ok: true, message });
const fail = (message: string): SetupResult => ({ ok: false, message });

async function googleError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? `Google answered ${res.status}`;
}

export async function checkStep(step: SetupStepId, input: SetupInput): Promise<SetupResult> {
  if (step === 'node' || step === 'tools' || step === 'login') {
    await refreshPath();
    const command = { node: 'node --version', tools: 'firebase --version', login: 'firebase login:list' }[step];
    const { code, output } = await shellOutput(command);
    if (step === 'login') {
      const who = /Logged in as (\S+)/.exec(output)?.[1];
      return who ? pass(`Logged in as ${who}`) : fail('Not logged in yet');
    }
    return code === 0 ? pass(`Found ${output.trim().split('\n').pop()}`) : fail('Not installed yet');
  }
  if (step === 'project') return pass('Checked with the next step');
  if (step === 'imagekit') {
    const keys = imagekitSchema.safeParse(input.imagekit);
    if (!keys.success) return fail('Fill in all three values');
    const res = await fetch('https://api.imagekit.io/v1/files?limit=1', { headers: { Authorization: `Basic ${Buffer.from(`${keys.data.privateKey}:`).toString('base64')}` } });
    return res.ok ? pass('ImageKit accepted the key') : fail(`ImageKit refused the key (${res.status})`);
  }

  const parsed = firebaseWebSchema.safeParse(input.firebase);
  if (!parsed.success) return fail('Paste the web app settings first: apiKey, authDomain, projectId and appId');
  const { apiKey, projectId } = parsed.data;
  const key = encodeURIComponent(apiKey);
  if (step === 'values') {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects?key=${key}`);
    if (res.ok) {
      const { authorizedDomains = [] } = (await res.json()) as { authorizedDomains?: string[] };
      return authorizedDomains.includes(`${projectId}.firebaseapp.com`) ? pass('The key belongs to this project') : fail('This API key belongs to another project');
    }
    const message = await googleError(res);
    // A project with no sign-in set up yet answers this; the key itself was accepted.
    return message.includes('CONFIGURATION_NOT_FOUND') ? pass('Google accepted the key') : fail(message);
  }
  if (step === 'database') {
    const res = await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/setup/check?key=${key}`);
    if (res.ok) return pass('The database answers');
    const message = await googleError(res);
    // Being refused by the rules, or finding no such record, both mean the database is there.
    const there = (res.status === 403 && /insufficient permissions/i.test(message)) || (res.status === 404 && /Document .* not found/i.test(message));
    return there ? pass('The database answers') : fail(message);
  }
  if (step === 'google') {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerId: 'google.com', continueUri: 'http://localhost' }),
    });
    return res.ok ? pass('Google sign-in is on') : fail(await googleError(res));
  }
  const res = await fetch(`https://${projectId}.web.app/signin.js`);
  return res.ok && (await res.text()).includes('/local/signin/callback') ? pass('The sign-in page is online') : fail('The sign-in page is not online yet');
}

/** `cloudDir` holds firebase.json, the rules and the hosting folder. */
export async function runStep(step: SetupStepId, input: SetupInput, cloudDir: string): Promise<SetupResult> {
  if (process.platform !== 'win32') return fail('Copy the command and run it in a terminal');
  const command = SETUP_STEPS.find((s) => s.id === step)?.command;
  if (!command) return fail('There is nothing to run for this step');
  let line = command;
  if (command.includes('<id>')) {
    const parsed = firebaseWebSchema.safeParse(input.firebase);
    if (!parsed.success) return fail('Paste the web app settings first');
    line = forProject(command, parsed.data.projectId);
  }
  await refreshPath();
  if (!(await inWindow(line, cloudDir))) return fail('The command did not finish. Its window shows why');
  return checkStep(step, input);
}
