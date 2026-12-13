/**
 * Keeps the installed app on the newest GitHub release: it is downloaded in the background and installed when the
 * app closes, or at once from the button beside the build number. The repository is private, so requests use the
 * sign-in of the GitHub CLI on this PC; no token is stored in the app.
 */
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import electronUpdater from 'electron-updater';
import type { DesktopUpdate, DesktopUpdateCheck } from '@yg/domain';
import { exec } from '../../../packages/runner/src/exec.js';

/** `owner/name`, set at build time by the release workflow (build.mjs). Empty in local builds. */
declare const __UPDATE_REPO__: string;

const CHECK_EVERY_MS = 5 * 60_000;
const NEWEST_WAIT_MS = 60_000;
let available: DesktopUpdate | null = null;

export const currentUpdate = () => available;

/** Asks GitHub now. Replaced once update watching starts (installed app only). */
let ask = async (): Promise<DesktopUpdateCheck> => ({ state: 'unavailable', reason: 'Only the installed app updates itself' });
export const checkUpdate = () => ask().catch((e: unknown): DesktopUpdateCheck => ({ state: 'unavailable', reason: e instanceof Error ? e.message.split('\n')[0]! : String(e) }));

/** Looks up the newest release first, so several pending updates are installed as one jump to the latest build. */
let newest: () => Promise<void> = async () => undefined;

export async function installUpdate() {
  if (!available) return;
  // A stuck check or download must not leave the button doing nothing: after a while install what is downloaded.
  await Promise.race([newest().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, NEWEST_WAIT_MS))]);
  electronUpdater.autoUpdater.quitAndInstall(true, true);
}

async function githubToken(): Promise<string | null> {
  const result = await exec('gh', ['auth', 'token']).catch(() => null);
  return (result?.code === 0 && result.stdout.trim()) || process.env.GH_TOKEN || null;
}

/** What the updater did, in `update.log` in the app's data folder: a packaged app has no console to read. */
function fileLogger() {
  const file = join(app.getPath('userData'), 'update.log');
  try { if (statSync(file).size > 1_000_000) writeFileSync(file, ''); } catch { /* not written yet */ }
  const write = (level: string) => (message?: unknown) => {
    try { appendFileSync(file, `${new Date().toISOString()} ${level} ${String(message)}\n`); } catch { /* logging must not break updating */ }
  };
  return { info: write('info'), warn: write('warn'), error: write('error'), debug: () => undefined };
}

export function watchForUpdates(changed: (update: DesktopUpdate) => void) {
  const [owner, repo] = __UPDATE_REPO__.split('/');
  if (!app.isPackaged || !owner || !repo) return;
  const { autoUpdater } = electronUpdater;
  const log = fileLogger();
  autoUpdater.logger = log;
  // Fetching only the changed parts does not work with a private repository: it can hang and nothing gets installed.
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.on('update-downloaded', (info) => { available = { version: info.version, ready: true }; changed(available); });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => log.info(`Checking (installed ${app.getVersion()})`));
  autoUpdater.on('update-not-available', (info) => log.info(`No newer release (latest ${info.version})`));
  autoUpdater.on('update-available', (info) => log.info(`Found ${info.version}, downloading`));
  autoUpdater.on('error', (error) => log.error(`Update failed: ${error.message}`));
  const check = async (): Promise<DesktopUpdateCheck> => {
    const token = await githubToken();
    if (!token) {
      log.warn('Update check skipped: sign in with `gh auth login`');
      return { state: 'unavailable', reason: 'Sign in with `gh auth login` first' };
    }
    autoUpdater.setFeedURL({ provider: 'github', owner, repo, private: true, token });
    const found = await autoUpdater.checkForUpdates();
    latest = found?.isUpdateAvailable ? found.downloadPromise ?? null : null;
    if (!found?.isUpdateAvailable) return { state: 'current', version: app.getVersion() };
    const { version } = found.updateInfo;
    return { state: available?.version === version ? 'ready' : 'downloading', version };
  };
  let latest: Promise<unknown> | null = null;
  // A release newer than the one already downloaded replaces it: wait for that download, then install it.
  newest = async () => { await check(); await latest; };
  ask = check;
  const run = () => { void check().catch((error: unknown) => log.error(`Update check failed: ${error instanceof Error ? error.message : String(error)}`)); };
  run();
  setInterval(run, CHECK_EVERY_MS).unref();
}
