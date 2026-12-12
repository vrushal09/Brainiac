import { create } from 'zustand';
import type { LocalUser } from '@/lib/local';

export type Theme = 'light' | 'dark' | 'system';
export type Density = 'compact' | 'comfortable';

interface SessionState {
  user: LocalUser | null;
  authReady: boolean;
  theme: Theme;
  density: Density;
  sidebarCollapsed: boolean;
  setUser: (u: LocalUser | null) => void;
  setTheme: (t: Theme) => void;
  setDensity: (d: Density) => void;
  toggleSidebar: () => void;
}

export function resolvedTheme(t: Theme): 'light' | 'dark' {
  return t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}

function applyTheme(t: Theme, animate = false) {
  const dark = resolvedTheme(t) === 'dark';
  const root = document.documentElement;
  const paint = () => {
    root.classList.toggle('dark', dark);
    // Keep the browser chrome (mobile address bar, PWA title bar) in step with the page.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#000000' : '#ffffff');
  };
  // Cross-fade when the user picks a theme (reduced motion turns it off in CSS); OS-driven changes switch at once.
  if (!animate || root.classList.contains('dark') === dark) return paint();
  if (document.startViewTransition) {
    document.startViewTransition(paint);
    return;
  }
  root.classList.add('theme-switching');
  window.setTimeout(() => root.classList.remove('theme-switching'), 280);
  paint();
}

export const useSession = create<SessionState>((set) => ({
  user: null,
  authReady: false,
  theme: (localStorage.getItem('yg.theme') as Theme) || 'system',
  density: (localStorage.getItem('yg.density') as Density) || 'compact',
  sidebarCollapsed: localStorage.getItem('yg.sidebar') === 'collapsed',
  setUser: (user) => set({ user, authReady: true }),
  setTheme: (theme) => {
    localStorage.setItem('yg.theme', theme);
    applyTheme(theme, true);
    set({ theme });
  },
  setDensity: (density) => {
    localStorage.setItem('yg.density', density);
    document.documentElement.dataset.density = density;
    set({ density });
  },
  toggleSidebar: () =>
    set((s) => {
      localStorage.setItem('yg.sidebar', s.sidebarCollapsed ? 'expanded' : 'collapsed');
      return { sidebarCollapsed: !s.sidebarCollapsed };
    }),
}));

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (useSession.getState().theme === 'system') applyTheme('system');
});

// Another tab changed the theme: follow it.
window.addEventListener('storage', (e) => {
  if (e.key !== 'yg.theme') return;
  const theme = (e.newValue as Theme | null) || 'system';
  applyTheme(theme);
  useSession.setState({ theme });
});
