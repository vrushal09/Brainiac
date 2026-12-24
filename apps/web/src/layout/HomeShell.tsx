import { useEffect, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate, useOutletContext } from 'react-router';
import { BookOpen, Cable, ChevronRight, CircleUser, LayoutGrid, Mail, Menu } from 'lucide-react';
import { useInvites } from '@/data/invites';
import { useMemberships } from '@/data/memberships';
import { Avatar } from '@/components/ui/Avatar';
import { BrainiacLogo } from '@/components/ui/BrainiacLogo';
import { BuildInfo, useUpdateShortcut } from '@/components/ui/BuildInfo';
import { useSession } from '@/stores/session';
import { requestTour } from '@/stores/tour';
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
  const invites = useInvites((s) => s.items.length);
  const navigate = useNavigate();
  const memberships = useMemberships();
  // The tour walks through a workspace, so without one it begins by making it.
  const takeTour = () => { setMobileNav(false); requestTour(); void navigate(memberships.data[0] ? `/${memberships.data[0].id}` : '/?new=1'); };
  useUpdateShortcut();
  useEffect(() => { void useInvites.getState().load(); }, []);
  // The mobile drawer closes once a link in it takes you somewhere.
  const [navAt, setNavAt] = useState(pathname);
  if (navAt !== pathname) { setNavAt(pathname); setMobileNav(false); }

  const context: HomeContext = { openNav: () => setMobileNav(true) };

  const sidebar = (
    <nav aria-label="Main" className="flex h-full w-60 flex-col bg-panel px-2 py-2 text-base">
      <div className="mb-3 flex h-8 items-center gap-2 px-2">
        <BrainiacLogo size={20} />
        <span className="font-semibold">Brainiac</span>
      </div>
      <div className="-mt-1 mb-1.5"><BuildInfo /></div>
      <div className="space-y-px">
        <NavItem to="/" end icon={<LayoutGrid size={15} />} label="Workspaces" />
        <NavItem to="/invitations" icon={<Mail size={15} />} label="Invitations" badge={invites > 0 && <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-accent-fg tabular-nums">{invites}</span>} />
        <p className="px-2 pt-3 pb-1 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">Your profile</p>
        <NavItem to="/profile" end icon={<CircleUser size={15} />} label="General" />
        <NavItem to="/profile/integrations" icon={<Cable size={15} />} label="Integrations" />
      </div>
      <button type="button" disabled={memberships.loading} onClick={takeTour} className="mt-auto mb-2 flex h-7 items-center gap-2 rounded-md px-2 text-fg-muted hover:bg-hover hover:text-fg">
        <span aria-hidden className="flex w-4 shrink-0 justify-center"><BookOpen size={15} /></span>Take the tour
      </button>
      <div className="space-y-1.5 border-t border-border pt-2">
        <Link to="/profile" className="flex items-center gap-2.5 rounded-lg border border-border bg-elevated p-2 hover:border-border-strong" title={user.email ?? undefined}>
          <Avatar id={user.uid} name={user.displayName ?? '?'} photoURL={user.photoURL} size={32} />
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-medium">{user.displayName ?? user.email}</span>
            {user.displayName && <span className="block truncate text-xs text-fg-subtle">{user.email}</span>}
          </span>
          <ChevronRight size={14} className="shrink-0 text-fg-subtle" aria-hidden />
        </Link>
        <div className="flex items-center justify-between pl-2">
          <span className="text-xs text-fg-subtle">Theme</span>
          <ThemeSwitch />
        </div>
      </div>
    </nav>
  );

  return (
    <div className="flex h-full overflow-clip bg-bg">
      <aside className="hidden shrink-0 border-r border-border md:block">{sidebar}</aside>
      {mobileNav && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setMobileNav(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <aside className="relative h-full w-60 border-r border-border shadow-pop" onClick={(e) => e.stopPropagation()}>{sidebar}</aside>
        </div>
      )}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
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
