/**
 * Brainiac desktop: a window on the Brainiac web app plus the Claude Code on this PC. The page never passes programs or
 * arbitrary paths; it names an account, a session, or a folder the user picked here.
 */
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentKind, DesktopAccount, DesktopProviders, DesktopSend } from '@yg/domain';
import { findAccounts } from '../../../packages/runner/src/accounts.js';
import { exec } from '../../../packages/runner/src/exec.js';
import { childEnv, claudeArgs, findClaude, runTurn, type Turn } from './claude.js';
import { allProviders, completeWithCodex, connectProvider, findCodex } from './providers.js';
import { readUsage } from './usage.js';
import { findSession, listSessions, readTranscript } from './sessions.js';
import { startServer, type YgServer } from '@yg/server';
import { agentDevice, codeFolder, forgetCodeFolder, pickCodeFolder, resumeAgents, startAgent, stopAgents } from './agent-runner.js';
import { checkUpdate, currentUpdate, installUpdate, watchForUpdates } from './updates.js';

const PORT = Number(process.env.YG_PORT) || 47100;
const here = dirname(fileURLToPath(import.meta.url));
/** Where apps/web/dist is: the checkout, or the installed app's resources. */
const repo = app.isPackaged ? process.resourcesPath : join(here, '..', '..', '..');
// Apps opened from the macOS Dock don't get the shell's PATH, which is where the AI CLIs are.
if (process.platform === 'darwin') {
  process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin')].filter(Boolean).join(':');
}

interface Settings { configDirs: string[]; folders: string[]; provider: AgentKind | null }

let server: YgServer;
let window: BrowserWindow | null = null;
const turns = new Map<string, Turn>();
let commandsAllowed = false;

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
async function settings(): Promise<Settings> {
  const saved = await readFile(settingsFile(), 'utf8').then((t) => JSON.parse(t) as Partial<Settings>).catch(() => ({} as Partial<Settings>));
  return { configDirs: saved.configDirs ?? [], folders: saved.folders ?? [], provider: saved.provider ?? null };
}
const save = (next: Settings) => writeFile(settingsFile(), JSON.stringify(next, null, 2));

async function providers(): Promise<DesktopProviders> {
  const [{ provider }, list] = await Promise.all([settings(), allProviders()]);
  return { selected: provider, list };
}

/** Signed-in Claude accounts: the default one and any extra config folders added here. */
async function accounts(): Promise<DesktopAccount[]> {
  const binary = findClaude();
  if (!binary) throw new Error('Claude Code was not found on this PC');
  const { configDirs } = await settings();
  const found: DesktopAccount[] = [];
  for (const dir of [null, ...configDirs]) {
    const result = await findAccounts(['claude'], { exec: (_, args, options) => exec(binary, args, options), env: childEnv(process.env, dir), homeDir: homedir() });
    for (const a of result) found.push({ id: dir ?? 'default', email: a.email, organization: a.organization, plan: a.plan });
  }
  return found;
}

/** `id` is 'default' or a config folder the user added; anything else is refused. */
async function configOf(id: unknown) {
  const { configDirs } = await settings();
  if (id !== 'default' && !configDirs.includes(id as string)) throw new Error('Unknown account');
  const dir = id === 'default' ? null : (id as string);
  return { env: dir, path: dir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude') };
}

async function chooseFolder(title: string): Promise<string | null> {
  const result = await dialog.showOpenDialog(window!, { title, properties: ['openDirectory', 'showHiddenFiles'] });
  return result.canceled ? null : result.filePaths[0] ?? null;
}

async function send(input: DesktopSend): Promise<{ runId: string }> {
  const binary = findClaude();
  if (!binary) throw new Error('Claude Code was not found on this PC');
  if (typeof input?.prompt !== 'string' || !input.prompt.trim()) throw new Error('Write a message first');
  if (!['plan', 'edit', 'full'].includes(input.permission)) throw new Error('Unknown permission');
  const config = await configOf(input.accountId);

  let cwd: string;
  if (input.sessionId) {
    const found = await findSession(config.path, input.sessionId);
    if (!found?.session) throw new Error('That session no longer exists');
    cwd = found.session.folder;
  } else {
    const known = new Set([...(await settings()).folders, ...(await listSessions(config.path)).map((s) => s.folder)]);
    if (!input.folder || !known.has(input.folder)) throw new Error('Choose a project folder');
    cwd = input.folder;
  }
  if (!existsSync(cwd)) throw new Error(`The folder ${cwd} no longer exists`);

  if (input.permission === 'full' && !commandsAllowed) {
    const { response } = await dialog.showMessageBox(window!, {
      type: 'warning', buttons: ['Cancel', 'Allow commands'], defaultId: 0, cancelId: 0,
      message: 'Let Claude run commands on this PC?',
      detail: `It can run any command, starting in ${cwd}, without asking again until you close Brainiac.`,
    });
    if (response !== 1) throw new Error('Commands were not allowed');
    commandsAllowed = true;
  }

  const runId = randomUUID();
  const emit = (event: object) => { if (window && !window.isDestroyed()) window.webContents.send('yg:event', { runId, ...event }); };
  turns.set(runId, runTurn({
    binary, args: claudeArgs(input), cwd, env: childEnv(process.env, config.env), prompt: input.prompt,
    onMessage: (message) => emit({ kind: 'message', message }),
    onDone: (result) => { turns.delete(runId); emit({ kind: 'done', ...result }); },
  }));
  return { runId };
}

/** One answer from Claude: read only, in an empty temp folder, stopped after a minute. */
async function complete(prompt: unknown): Promise<string> {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 60_000) throw new Error('Nothing to answer');
  const { provider } = await settings();
  const binary = findClaude();
  if (provider !== 'codex' && !binary) throw new Error('Claude Code was not found on this PC');
  const cwd = await mkdtemp(join(tmpdir(), 'vbot-assist-'));
  try {
    // The provider chosen in Settings is the one that answers.
    if (provider === 'codex') return await completeWithCodex(prompt, cwd);
    if (!binary) throw new Error('Claude Code was not found on this PC');
    return await new Promise<string>((resolve, reject) => {
      const parts: string[] = [];
      const turn = runTurn({
        binary, args: claudeArgs({ sessionId: null, model: null, effort: null, permission: 'plan' }), cwd,
        env: childEnv(process.env, null), prompt,
        onMessage: (m) => { if (m.role === 'assistant') parts.push(m.text); },
        onDone: (r) => { clearTimeout(timer); if (r.error) reject(new Error(r.error)); else resolve(parts.join('\n')); },
      });
      const timer = setTimeout(() => { turn.stop(); reject(new Error('Claude took too long to answer')); }, 60_000);
    });
  } finally {
    void rm(cwd, { recursive: true, force: true });
  }
}

/** Presses Win+H, the Windows voice typing shortcut; it types into the focused box. */
async function voiceTyping() {
  if (process.platform !== 'win32') throw new Error('Voice input needs Windows voice typing');
  const script = [
    `Add-Type -Namespace Yg -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'`,
    // Win down, H down, H up, Win up.
    ...[[0x5b, 0], [0x48, 0], [0x48, 2], [0x5b, 2]].map(([key, flags]) => `[Yg.Keys]::keybd_event(${key}, 0, ${flags}, [System.UIntPtr]::Zero)`),
  ].join('; ');
  const done = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]);
  if (done.code !== 0) throw new Error('Windows voice typing could not be opened. Press Win+H');
}

function handle<A extends unknown[]>(channel: string, fn: (...args: A) => unknown) {
  ipcMain.handle(`yg:${channel}`, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!event.senderFrame?.url.startsWith(`${server.origin}/`)) throw new Error('Not allowed');
    return fn(...(args as A));
  });
}

function register() {
  handle('update', currentUpdate);
  handle('dictate', voiceTyping);
  handle('checkUpdate', checkUpdate);
  handle('installUpdate', installUpdate);
  handle('providers', providers);
  handle('usage', async () => readUsage((await settings()).configDirs));
  handle('useProvider', async (agent: AgentKind) => {
    await connectProvider(agent);
    await save({ ...(await settings()), provider: agent });
    return providers();
  });
  handle('disconnectProvider', async () => {
    await save({ ...(await settings()), provider: null });
    return providers();
  });
  handle('accounts', accounts);
  handle('addAccountFolder', async () => {
    const dir = await chooseFolder('Choose another Claude config folder (CLAUDE_CONFIG_DIR)');
    const current = await settings();
    if (dir && !current.configDirs.includes(dir)) await save({ ...current, configDirs: [...current.configDirs, dir] });
    return accounts();
  });
  handle('sessions', async (id: string) => listSessions((await configOf(id)).path));
  handle('transcript', async (id: string, sessionId: string) => readTranscript((await configOf(id)).path, sessionId));
  handle('pickFolder', async () => {
    const folder = await chooseFolder('Choose a project folder');
    const current = await settings();
    if (folder && !current.folders.includes(folder)) await save({ ...current, folders: [folder, ...current.folders].slice(0, 30) });
    return folder;
  });
  handle('agentDevice', (workspaceId: string) => agentDevice(workspaceId));
  handle('startAgent', (workspaceId: string, deviceId: string, token: string) => startAgent(server.origin, workspaceId, deviceId, token));
  handle('pickCodeFolder', async () => {
    const folder = await chooseFolder('Choose the folder with this project’s code');
    return folder ? pickCodeFolder(folder) : null;
  });
  handle('codeFolder', (repoUrl: string) => codeFolder(repoUrl));
  handle('forgetCodeFolder', (repoUrl: string) => forgetCodeFolder(repoUrl));
  handle('send', send);
  handle('stop', (runId: string) => turns.get(runId)?.stop());
  handle('complete', complete);
}

function openOutside(url: string) {
  // Previews are plain http on this PC.
  if (url.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1):\d+(\/|$)/.test(url)) void shell.openExternal(url);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1280, height: 840, minWidth: 800, minHeight: 600, title: 'Brainiac', autoHideMenuBar: true,
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${server.origin}/`)) return;
    event.preventDefault();
    openOutside(url);
  });
  window.on('closed', () => { window = null; });
  void window.loadURL(server.origin);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { window.restore(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { turns.forEach((t) => t.stop()); stopAgents(); server?.close(); });
  void app.whenReady().then(async () => {
    const webDir = join(repo, 'apps', 'web', 'dist');
    try {
      if (!existsSync(join(webDir, 'index.html'))) throw new Error('Build the web app first: npm run desktop');
      server = await startServer({ webDir, port: PORT, onSignedIn: () => { if (window) { window.restore(); window.focus(); } } });
    } catch (error) {
      dialog.showErrorBox('Brainiac could not start', (error as Error).message);
      app.quit();
      return;
    }
    // The runner and the agents it starts must find Claude Code and Codex, even when they aren't on the PATH.
    for (const cli of [findClaude(), findCodex()]) {
      if (cli) process.env.PATH = [process.env.PATH, dirname(cli)].filter(Boolean).join(delimiter);
    }
    register();
    createWindow();
    void resumeAgents(server.origin);
    watchForUpdates((update) => { if (window && !window.isDestroyed()) window.webContents.send('yg:update', update); });
  });
}
