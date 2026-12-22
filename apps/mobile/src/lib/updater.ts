import { Browser } from '@capacitor/browser';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { toast } from 'sonner';
import { create } from 'zustand';

interface AppUpdatePlugin {
  getVersion(): Promise<{ versionCode: number; versionName: string }>;
  canInstallPackages(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<void>;
  downloadAndInstall(options: { url: string; token?: string }): Promise<{ status: 'installing' | 'needs_permission' }>;
  addListener(
    eventName: 'updateDownloadProgress',
    listenerFunc: (info: { received: number; total: number }) => void,
  ): Promise<PluginListenerHandle>;
}

const AppUpdate = registerPlugin<AppUpdatePlugin>('AppUpdate');

const UPDATE_REPO = (import.meta.env.VITE_UPDATE_REPO as string | undefined) || 'vrushal09/Brainiac';
const BUILD_NUMBER = Number(import.meta.env.VITE_BUILD_NUMBER) || 0;
const TOKEN_KEY = 'brainiac.mobile.github_token';
const CHECK_EVERY_MS = 30 * 60_000;

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current'; version: string; build: number }
  | { state: 'available'; version: string; build: number; assetUrl: string; htmlUrl: string; size: number }
  | { state: 'downloading'; version: string; progress: number | null }
  | { state: 'needs_permission'; version: string; assetUrl: string; htmlUrl: string }
  | { state: 'auth_required'; htmlUrl: string }
  | { state: 'error'; message: string };

interface UpdaterStore {
  installed: { version: string; build: number };
  status: UpdateStatus;
  token: string;
  setToken: (token: string) => void;
  refreshInstalled: () => Promise<{ version: string; build: number }>;
  check: (silent?: boolean) => Promise<void>;
  install: () => Promise<void>;
  openReleasesPage: () => Promise<void>;
}

function readToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function parseVersionTuple(version: string): number[] {
  return version
    .replace(/^v/i, '')
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .filter((n) => Number.isFinite(n));
}

export function isNewerVersion(candidateVersion: string, currentVersion: string, candidateBuild = 0, currentBuild = 0): boolean {
  const a = parseVersionTuple(candidateVersion);
  const b = parseVersionTuple(currentVersion);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av > bv;
  }
  return candidateBuild > 0 && currentBuild > 0 && candidateBuild > currentBuild;
}

interface GitHubAsset {
  name: string;
  url: string;
  browser_download_url: string;
  size: number;
}

interface GitHubRelease {
  tag_name: string;
  html_url: string;
  assets: GitHubAsset[];
}

export const useMobileUpdater = create<UpdaterStore>((set, get) => ({
  installed: {
    version: BUILD_NUMBER ? `0.1.${BUILD_NUMBER}` : '0.1.0',
    build: BUILD_NUMBER,
  },
  status: { state: 'idle' },
  token: readToken(),

  setToken(next: string) {
    const trimmed = next.trim();
    try {
      if (trimmed) localStorage.setItem(TOKEN_KEY, trimmed);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Ignore storage errors
    }
    set({ token: trimmed });
  },

  async refreshInstalled() {
    if (!Capacitor.isNativePlatform()) {
      return get().installed;
    }
    try {
      const info = await AppUpdate.getVersion();
      const installed = { version: info.versionName, build: info.versionCode };
      set({ installed });
      return installed;
    } catch {
      return get().installed;
    }
  },

  async check(silent = false) {
    const cur = get().status;
    if (cur.state === 'checking' || cur.state === 'downloading') return;
    if (!silent) set({ status: { state: 'checking' } });

    const installed = await get().refreshInstalled();
    const token = get().token;
    const releasesUrl = `https://github.com/${UPDATE_REPO}/releases/latest`;

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
      };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers });
      // GitHub limits requests made without a token; that is not a missing sign-in.
      if (!token && (res.status === 403 || res.status === 429)) {
        throw new Error('GitHub is limiting update checks. Try again later.');
      }
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        if (!silent || res.status === 401) {
          set({ status: { state: 'auth_required', htmlUrl: releasesUrl } });
        }
        return;
      }
      if (!res.ok) {
        throw new Error(`GitHub returned ${res.status}`);
      }

      const release = (await res.json()) as GitHubRelease;
      const apk = release.assets.find((a) => /^Brainiac-Mobile-.*\.apk$/i.test(a.name));
      if (!apk) {
        set({ status: { state: 'current', version: installed.version, build: installed.build } });
        return;
      }

      const match = /Brainiac-Mobile-([0-9.]+)\.apk/i.exec(apk.name);
      const remoteVersion = match?.[1] ?? release.tag_name.replace(/^v/i, '');
      const remoteBuild = Number(remoteVersion.split('.').pop()) || 0;

      if (isNewerVersion(remoteVersion, installed.version, remoteBuild, installed.build)) {
        const nextStatus: UpdateStatus = {
          state: 'available',
          version: remoteVersion,
          build: remoteBuild,
          // Private repos require the API asset URL with Accept: application/octet-stream.
          assetUrl: token ? apk.url : apk.browser_download_url,
          htmlUrl: release.html_url || releasesUrl,
          size: apk.size,
        };
        set({ status: nextStatus });
        if (silent) {
          toast.info(`Brainiac Mobile ${remoteVersion} is available`, {
            description: 'Open Account to download and install the update.',
          });
        }
      } else {
        set({ status: { state: 'current', version: installed.version, build: installed.build } });
      }
    } catch (err) {
      if (!silent) {
        set({
          status: {
            state: 'error',
            message: err instanceof Error ? err.message : 'Update check failed',
          },
        });
      }
    }
  },

  async install() {
    const cur = get().status;
    if (cur.state !== 'available' && cur.state !== 'needs_permission') return;

    if (!Capacitor.isNativePlatform()) {
      await get().openReleasesPage();
      return;
    }

    const { version, assetUrl, htmlUrl } = cur;
    const token = get().token;
    set({ status: { state: 'downloading', version, progress: 0 } });

    let listener: PluginListenerHandle | null = null;
    try {
      listener = await AppUpdate.addListener('updateDownloadProgress', ({ received, total }) => {
        const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null;
        set({ status: { state: 'downloading', version, progress: pct } });
      });

      const res = await AppUpdate.downloadAndInstall({ url: assetUrl, token: token || undefined });
      if (res.status === 'needs_permission') {
        set({ status: { state: 'needs_permission', version, assetUrl, htmlUrl } });
        toast.info('Allow "Install unknown apps" for Brainiac Mobile, then tap Install Update again.');
        return;
      }
      set({ status: { state: 'available', version, build: 0, assetUrl, htmlUrl, size: 0 } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not download update';
      set({ status: { state: 'error', message: msg } });
      toast.error(msg);
    } finally {
      await listener?.remove().catch(() => undefined);
    }
  },

  async openReleasesPage() {
    const url = `https://github.com/${UPDATE_REPO}/releases/latest`;
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
    } else {
      window.open(url, '_blank', 'noopener');
    }
  },
}));

let watcherStarted = false;

export function startMobileUpdateWatcher() {
  if (watcherStarted || !Capacitor.isNativePlatform()) return;
  watcherStarted = true;
  void useMobileUpdater.getState().refreshInstalled().then(() => {
    void useMobileUpdater.getState().check(true);
  });
  setInterval(() => {
    void useMobileUpdater.getState().check(true);
  }, CHECK_EVERY_MS);
}
