import type { User } from 'firebase/auth';
import { create } from 'zustand';
import { setBackgroundLiveSync, syncNativeStatusBar } from '@/lib/native';

export type ThemeMode = 'light' | 'dark' | 'system';

const THEME_KEY = 'yg.mobile.theme';
const LIVE_SYNC_KEY = 'yg.mobile.live_sync';
const LAST_WS_KEY = 'yg.mobile.last_ws';

function readTheme(): ThemeMode {
  const v = localStorage.getItem(THEME_KEY);
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'dark';
}

function readLiveSync(): boolean {
  const v = localStorage.getItem(LIVE_SYNC_KEY);
  return v !== 'false';
}

export function applyThemeToDom(mode: ThemeMode) {
  const prefersDark =
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = mode === 'dark' || (mode === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', dark);
  void syncNativeStatusBar(dark);
}

interface SessionState {
  user: User | null;
  authReady: boolean;
  theme: ThemeMode;
  liveSyncEnabled: boolean;
  lastWorkspaceId: string | null;
  workspaceSheetOpen: boolean;
  setUser(user: User | null): void;
  setTheme(theme: ThemeMode): void;
  setLiveSyncEnabled(enabled: boolean): void;
  setLastWorkspaceId(wsId: string | null): void;
  setWorkspaceSheetOpen(open: boolean): void;
}

export const useMobileSession = create<SessionState>((set) => {
  const initialTheme = readTheme();
  if (typeof document !== 'undefined') applyThemeToDom(initialTheme);

  return {
    user: null,
    authReady: false,
    theme: initialTheme,
    liveSyncEnabled: readLiveSync(),
    lastWorkspaceId: localStorage.getItem(LAST_WS_KEY),
    workspaceSheetOpen: false,
    setUser: (user) => set({ user, authReady: true }),
    setTheme: (theme) => {
      localStorage.setItem(THEME_KEY, theme);
      applyThemeToDom(theme);
      set({ theme });
    },
    setLiveSyncEnabled: (liveSyncEnabled) => {
      localStorage.setItem(LIVE_SYNC_KEY, String(liveSyncEnabled));
      void setBackgroundLiveSync(liveSyncEnabled);
      set({ liveSyncEnabled });
    },
    setLastWorkspaceId: (lastWorkspaceId) => {
      if (lastWorkspaceId) localStorage.setItem(LAST_WS_KEY, lastWorkspaceId);
      else localStorage.removeItem(LAST_WS_KEY);
      set({ lastWorkspaceId });
    },
    setWorkspaceSheetOpen: (workspaceSheetOpen) => set({ workspaceSheetOpen }),
  };
});
