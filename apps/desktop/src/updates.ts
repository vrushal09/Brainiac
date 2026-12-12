/**
 * Keeps the installed app on the newest GitHub release: it is downloaded in the background and installed when the
 * app closes, or at once from the button beside the build number. The repository is private, so requests use the
 * sign-in of the GitHub CLI on this PC; no token is stored in the app.
 */
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import electronUpdater from 'electron-updater';
import type { DesktopUpdate } from '@yg/domain';
import { exec } from '../../../packages/runner/src/exec.js';

/** `owner/name`, set at build time by the release workflow (build.mjs). Empty in local builds. */
declare const __UPDATE_REPO__: string;

const CHECK_EVERY_MS = 5 * 60_000;
let available: DesktopUpdate | null = null;

export const currentUpdate = () => available;

export function installUpdate() {
  if (available) electronUpdater.autoUpdater.quitAndInstall(true, true);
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
  autoUpdater.on('error', (error) => log.error(`Update failed: ${error.message}`));
  const check = async () => {
    const token = await githubToken();
    if (!token) return log.warn('Update check skipped: sign in with `gh auth login`');
    autoUpdater.setFeedURL({ provider: 'github', owner, repo, private: true, token });
    await autoUpdater.checkForUpdates();
  };
  const run = () => { void check().catch((error: unknown) => log.error(`Update check failed: ${error instanceof Error ? error.message : String(error)}`)); };
  run();
  setInterval(run, CHECK_EVERY_MS).unref();
}
