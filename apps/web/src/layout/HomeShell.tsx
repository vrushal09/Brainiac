import { useState, type ReactNode } from 'react';
import { Outlet, useLocation, useOutletContext } from 'react-router';
import { LayoutGrid, Menu } from 'lucide-react';
import { BuildInfo } from '@/components/ui/BuildInfo';
import { useSession } from '@/stores/session';
import { NavItem, ThemeSwitch } from './Sidebar';

interface HomeContext {
  openNav: () => void;
}

const useHome = () => useOutletContext<HomeContext>();

/** Sidebar + page frame for the screens outside any workspace. */
export function HomeShell() {
  const user = useSession((s) => s.user)!;
  const [mobileNav, setMobileNav] = useState(false);
  const { pathname } = useLocation();
  // The mobile drawer closes once a link in it takes you somewhere.
  const [navAt, setNavAt] = useState(pathname);
  if (navAt !== pathname) { setNavAt(pathname); setMobileNav(false); }

  const context: HomeContext = { openNav: () => setMobileNav(true) };

  const sidebar = (
    <nav aria-label="Main" className="flex h-full w-60 flex-col bg-panel px-2 py-2 text-base">
      <div className="mb-3 flex h-8 items-center gap-2 px-2">
        <img src="/favicon.svg" alt="" className="h-5 w-5" />
        <span className="font-semibold">Brainiac</span>
      </div>
      <div className="-mt-1 mb-1.5"><BuildInfo /></div>
      <div className="space-y-px">
        <NavItem to="/" end icon={<LayoutGrid size={15} />} label="Workspaces" />
      </div>
      <div className="mt-auto border-t border-border pt-2">
        <p className="truncate px-2 pb-1 text-xs text-fg-subtle" title={user.email ?? undefined}>{user.email}</p>
        <div className="flex justify-end"><ThemeSwitch /></div>
      </div>
    </nav>
  );

  return (
    <div className="flex h-full bg-bg">
      <aside className="hidden shrink-0 border-r border-border md:block">{sidebar}</aside>
      {mobileNav && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setMobileNav(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <aside className="relative h-full w-60 border-r border-border shadow-pop" onClick={(e) => e.stopPropagation()}>{sidebar}</aside>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <Outlet context={context} />
      </main>
    </div>
  );
}

export function HomeHeader({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  const { openNav } = useHome();
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
      <button type="button" className="rounded-md p-1.5 text-fg-muted hover:bg-hover md:hidden" onClick={openNav} aria-label="Open navigation"><Menu size={16} /></button>
      <h1 className="font-semibold">{title}</h1>
      {count !== undefined && <span className="text-xs text-fg-subtle">{count}</span>}
      {children && <div className="ml-auto">{children}</div>}
    </header>
  );
}
