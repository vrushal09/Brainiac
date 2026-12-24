import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { DropdownMenu } from 'radix-ui';
import { collection, doc, limit, onSnapshot, query, where } from '@yg/localdb/client';
import { toast } from 'sonner';
import { ArrowRightLeft, BookOpen, Bookmark, CalendarClock, ChevronDown, ChevronRight, CircleDot, FileText, Hexagon, Inbox, Link2, Monitor, Moon, MoreHorizontal, PanelLeftClose, Plus, Search, Settings, SquarePen, Star, Sun, WifiOff, Workflow, X } from 'lucide-react';
import { type Team, type Notification, type Workspace } from '@yg/domain';
import { WorkCount } from '@/components/agents/WorkCount';
import { UsageRings } from '@/components/agents/UsageRings';
import { TransferDialog } from '@/components/workspace/TransferDialog';
import { useTransfers } from '@/data/transfers';
import { useWorkspace } from '@/data/workspace';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { reorderFavorites, toggleFavorite, useFavorites, type Favorite } from '@/data/recents';
import { orderTeams, useSidebarPrefs } from '@/data/sidebar';
import { auth, db, googleSignIn, signOut } from '@/lib/local';
import { webOrigin } from '@/lib/desktop';
import { errorMessage } from '@/lib/api';
import { cn, modKey } from '@/lib/utils';
import { useSession, type Theme } from '@/stores/session';
import { useUi } from '@/stores/ui';
import { ChartGantt, LayoutGrid, LayoutList, LogOut } from 'lucide-react';
import { WorkspaceLogo } from '@/components/ui/WorkspaceLogo';
import { useMemberships } from '@/data/memberships';
import { useLiveDoc } from '@/hooks/useLive';
import { useStartTour } from '@/hooks/useStartTour';
import { Avatar } from '@/components/ui/Avatar';
import { BuildInfo } from '@/components/ui/BuildInfo';
import { SortableList } from '@/components/ui/SortableList';

export function Sidebar() {
  const ws = useWorkspace();
  const { openCreate, setPalette } = useUi();
  const toggleSidebar = useSession((s) => s.toggleSidebar);
  const base = `/${ws.workspace.id}`;
  const side = useSidebarPrefs(ws.workspace.id);
  const favorites = useFavorites();
  const favs = favorites.data.filter((f) => f.workspaceId === ws.workspace.id && f.kind !== 'project' && !(f.kind === 'team' && ws.archivedTeamIds.has(f.targetId)));
  const isFav = (kind: string, id: string) => favs.some((f) => f.kind === kind && f.targetId === id);
  return (
    <nav aria-label="Main" className="flex h-full w-60 flex-col bg-panel px-2 py-2 text-base">
      <div className="flex items-center gap-0.5">
        <WorkspaceSwitcher />
        <button
          onClick={toggleSidebar} aria-label={`Hide sidebar (${modKey}\\)`} title={`Hide sidebar (${modKey}\\)`}
          className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg md:flex"
        >
          <PanelLeftClose size={15} />
        </button>
      </div>
      <div className="-mt-1 mb-1.5"><BuildInfo /></div>
      <div className="mb-2 flex gap-1 px-0.5">
        <button onClick={() => setPalette(true)} className="flex h-7 flex-1 items-center gap-2 rounded-md border border-border bg-bg px-2 text-sm text-fg-subtle transition-colors hover:border-border-strong hover:text-fg-muted">
          <Search size={13} /> Search <span className="kbd ml-auto">{modKey}K</span>
        </button>
        {ws.can('issues.create') && (
          <button data-tour="new-issue" onClick={() => openCreate()} aria-label="New issue (C)" title="New issue (C)" className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-bg text-fg-muted transition-colors hover:border-border-strong hover:text-fg">
            <SquarePen size={14} />
          </button>
        )}
      </div>
      <div className="space-y-px">
        <NavItem tour="nav-inbox" to={`${base}/inbox`} icon={<Inbox size={15} />} label="Inbox" badge={<><RequestBadge /><UnreadBadge of={(n) => !!n.chatId} /></>} />
      </div>
      <div className="-mx-2 mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-gutter:stable]">
        <Section id="workspace" label="Workspace" collapsed={side.isCollapsed('section:workspace')} onToggle={() => side.toggleCollapsed('section:workspace')}>
          <div className="space-y-px">
            <NavItem end tour="nav-issues" to={`${base}/issues`} icon={<LayoutList size={15} />} label="Issues" />
            <NavItem tour="nav-roadmap" to={`${base}/roadmap`} icon={<ChartGantt size={15} />} label="Roadmap" />
            <NavItem to={`${base}/views`} icon={<Bookmark size={15} />} label="Views" also={`${base}/view/`} />
            <NavItem tour="nav-docs" to={`${base}/docs`} icon={<FileText size={15} />} label="Documents" />
            <NavItem tour="nav-automations" to={`${base}/automations`} icon={<Workflow size={15} />} label="Automations" badge={<WorkCount />} />
            <NavItem tour="nav-workflows" to={`${base}/workflows`} icon={<CalendarClock size={15} />} label="Workflows (cron)" />
          </div>
        </Section>
        <Favorites base={base} favs={favs} collapsed={side.isCollapsed('section:favorites')} onToggle={() => side.toggleCollapsed('section:favorites')} />
        <ProjectsAccordion base={base} side={side} isFav={isFav} />
      </div>
      <ConnectionStatus />
      <UsageRings />
      <div className="flex items-center gap-1 border-t border-border pt-1.5">
        <NavItem tour="nav-settings" to={`${base}/settings`} className="min-w-0 flex-1" icon={<Settings size={15} />} label="Settings" />
        <ThemeSwitch />
        <ProfileButton />
      </div>
    </nav>
  );
}

/** Your picture, always in reach: profile, sign-ins and preferences. */
function ProfileButton() {
  const user = useSession((s) => s.user);
  if (!user) return null;
  return (
    <Link to="/profile" aria-label="Your profile" title="Your profile" className="flex shrink-0 rounded-full">
      <Avatar id={user.uid} name={user.displayName ?? '?'} photoURL={user.photoURL} size={24} />
    </Link>
  );
}

const menuItem = 'flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-base outline-none data-[highlighted]:bg-hover';

function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={label} title={label}
        className="ml-0.5 flex h-7 w-6 shrink-0 items-center justify-center rounded text-fg-subtle opacity-0 transition hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover/item:opacity-100 data-[state=open]:bg-hover data-[state=open]:opacity-100"
      >
        <MoreHorizontal size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" side="right" sideOffset={6} className="z-50 w-56 animate-in rounded-lg bg-elevated p-1 shadow-pop">
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function copyLink(path: string) {
  navigator.clipboard.writeText(`${webOrigin()}${path}`).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'));
}

function favoriteToggle(workspaceId: string, kind: string, id: string, label: string, on: boolean) {
  toggleFavorite(workspaceId, kind, id, label, !on)
    .then(() => toast.success(on ? 'Removed from favorites' : 'Added to favorites'))
    .catch((e: unknown) => toast.error(errorMessage(e)));
}

function TeamMenu({ team, base, fav }: { team: Team; base: string; fav: boolean }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const openCreate = useUi((s) => s.openCreate);
  const [transferring, setTransferring] = useState(false);
  return (
    <>
    <RowMenu label={`${team.name} options`}>
      {ws.can('issues.create') && <DropdownMenu.Item onSelect={() => openCreate({ teamId: team.id })} className={menuItem}><SquarePen size={14} />New issue</DropdownMenu.Item>}
      <DropdownMenu.Separator className="my-1 h-px bg-border" />
      <DropdownMenu.Item onSelect={() => favoriteToggle(ws.workspace.id, 'team', team.id, team.name, fav)} className={menuItem}>
        <Star size={14} className={cn(fav && 'fill-warning text-warning')} />{fav ? 'Remove from favorites' : 'Add to favorites'}
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => copyLink(`${base}/team/${team.id}`)} className={menuItem}><Link2 size={14} />Copy link</DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => navigate(`${base}/team/${team.id}/settings`)} className={menuItem}><Settings size={14} />Project settings</DropdownMenu.Item>
      {ws.can('teams.manage') && <DropdownMenu.Item onSelect={() => setTransferring(true)} className={menuItem}><ArrowRightLeft size={14} />Transfer to workspace</DropdownMenu.Item>}
    </RowMenu>
    {transferring && <TransferDialog project={team} onClose={() => setTransferring(false)} />}
    </>
  );
}

const THEMES: { value: Theme; label: string; Icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
];

/** One-click theme choice, always in reach at the bottom of the sidebar. */
export function ThemeSwitch() {
  const { theme, setTheme } = useSession();
  return (
    <div role="radiogroup" aria-label="Theme" className="flex shrink-0 rounded-md border border-border bg-bg p-0.5"
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (THEMES.findIndex((t) => t.value === theme) + step + THEMES.length) % THEMES.length;
        setTheme(THEMES[next]!.value);
        e.currentTarget.querySelectorAll('button')[next]?.focus();
      }}>
      {THEMES.map(({ value, label, Icon }) => (
        <button
          key={value} role="radio" aria-checked={theme === value} aria-label={`${label} theme`} title={`${label} theme`} tabIndex={theme === value ? 0 : -1}
          onClick={() => setTheme(value)}
          className={cn('flex h-6 w-6 items-center justify-center rounded-sm transition-colors', theme === value ? 'bg-accent-soft text-accent-text' : 'text-fg-subtle hover:text-fg')}
        >
          <Icon size={12} />
        </button>
      ))}
    </div>
  );
}

/** Height-animated show/hide (grid-rows 0fr ↔ 1fr), so collapsing feels smooth rather than snapping. */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className={cn('grid transition-[grid-template-rows,opacity] duration-200 ease-out', open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')} inert={!open}>
      {/* Clip only while closed/closing: an open list must let a dragged row (and its shadow) move past its edges. */}
      <div className={cn('min-h-0', open ? 'overflow-visible' : 'overflow-hidden')}>{children}</div>
    </div>
  );
}

/** The workspace's projects (stored as teams). */
function ProjectsAccordion({ base, side, isFav }: { base: string; side: ReturnType<typeof useSidebarPrefs>; isFav: (kind: string, id: string) => boolean }) {
  const ws = useWorkspace();
  const open = !side.isCollapsed('section:projects');
  const own = orderTeams(ws.teams, side.prefs.teamOrder);
  return (
    <div>
      <div className="flex items-center">
        <NavItem end to={`${base}/projects`} className="min-w-0 flex-1" icon={<Hexagon size={15} className="text-accent" />} label="Projects" />
        <button
          onClick={() => side.toggleCollapsed('section:projects')} aria-expanded={open} aria-label={open ? 'Hide project list' : 'Show project list'}
          className="ml-0.5 flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition hover:bg-hover hover:text-fg"
        >
          <ChevronRight size={13} className={cn('transition-transform duration-200', open && 'rotate-90')} />
        </button>
      </div>
      <Collapse open={open}>
        <div className="mt-px ml-4 space-y-px border-l border-border pl-1.5" role="group" aria-label="Projects">
          {own.length === 0 && <p className="px-2 py-1 text-xs text-fg-subtle">No projects yet.</p>}
          {own.length > 0 && (
            <SortableList items={own} label="projects" onReorder={(ids) => side.save({ teamOrder: ids })} render={(t, handle) => {
              return (
                <div className="pb-px">
                  {handle}
                  <div className="group/item flex items-center">
                    <NavItem
                      to={`${base}/team/${t.id}`} className="min-w-0 flex-1"
                      icon={<ProjectIcon project={t} size={13} />} label={t.name}
                      trailing={t.private ? <span className="shrink-0 text-[10px] text-fg-subtle group-hover/item:hidden">private</span> : null}
                    />
                    <TeamMenu team={t} base={base} fav={isFav('team', t.id)} />
                  </div>
                </div>
              );
            }} />
          )}
        </div>
      </Collapse>
    </div>
  );
}

function Section({ id, label, collapsed, onToggle, action, children }: {
  id: string; label: string; collapsed: boolean; onToggle: () => void; action?: { label: string; onClick: () => void }; children: ReactNode;
}) {
  return (
    <section aria-labelledby={`sidebar-${id}`} className="group/sec mb-3">
      <div className="mb-0.5 flex items-center">
        <button
          id={`sidebar-${id}`} onClick={onToggle} aria-expanded={!collapsed}
          className="group/head flex h-6 min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-xs font-medium text-fg-subtle transition-colors hover:bg-hover hover:text-fg-muted"
        >
          {label}
          <ChevronRight size={12} className={cn('opacity-0 transition duration-200 group-hover/head:opacity-100 group-focus-visible/head:opacity-100', !collapsed && 'rotate-90', collapsed && 'opacity-100')} />
        </button>
        {action && (
          <button
            onClick={action.onClick} aria-label={action.label} title={action.label}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle opacity-0 transition hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover/sec:opacity-100"
          >
            <Plus size={13} />
          </button>
        )}
      </div>
      <Collapse open={!collapsed}>{children}</Collapse>
    </section>
  );
}

export function NavItem({ to, icon, label, ariaLabel, badge, trailing, end, team, also, tour, className }: {
  to: string; end?: boolean; icon: ReactNode; label: string; ariaLabel?: string; badge?: ReactNode; trailing?: ReactNode; className?: string;
  /** For links that differ only by `?team=` (the Projects page): active only when the team filter matches. */
  team?: string | null;
  /** Another path that belongs to this link, e.g. one view under Views. */
  also?: string;
  /** Its name in the tour (components/tour/steps.ts). */
  tour?: string;
}) {
  const location = useLocation();
  const searchMatches = team === undefined || new URLSearchParams(location.search).get('team') === team;
  return (
    <NavLink
      data-tour={tour} to={to} end={end} draggable={false} aria-label={ariaLabel}
      className={({ isActive }) => cn(
        'relative flex h-7 items-center gap-2 rounded-md px-2 text-fg-muted transition-colors duration-100 hover:bg-hover hover:text-fg',
        (isActive || (!!also && location.pathname.startsWith(also))) && searchMatches && 'bg-accent-soft font-medium text-accent-text',
        className,
      )}
    >
      <span aria-hidden className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
      {trailing}
    </NavLink>
  );
}

function favoriteLink(base: string, f: Favorite): string {
  switch (f.kind) {
    case 'issue': return `${base}/issue/${f.label.split(' ')[0]}`;
    case 'docs': case 'doc': return `${base}/docs/${f.targetId}`;
    default: return `${base}/${f.kind}/${f.targetId}`;
  }
}

function Favorites({ base, favs, collapsed, onToggle }: { base: string; favs: Favorite[]; collapsed: boolean; onToggle: () => void }) {
  const ws = useWorkspace();
  if (!favs.length) return null;
  const iconOf = (f: Favorite) => {
    if (f.kind === 'team') { const t = ws.teamById.get(f.targetId); return t ? <ProjectIcon project={t} size={13} /> : <CircleDot size={13} />; }
    if (f.kind === 'view') return <Bookmark size={13} />;
    if (f.kind === 'docs' || f.kind === 'doc') return <FileText size={13} />;
    return <CircleDot size={13} />;
  };
  const labelOf = (f: Favorite) => (f.kind === 'team' ? ws.teamById.get(f.targetId)?.name : undefined) ?? f.label;
  return (
    <Section id="favorites" label="Favorites" collapsed={collapsed} onToggle={onToggle}>
      <SortableList items={favs} label="favorites" onReorder={(ids) => {
        const byId = new Map(favs.map((f) => [f.id, f]));
        reorderFavorites(ids.map((id) => byId.get(id)!)).catch((e: unknown) => toast.error(errorMessage(e)));
      }} render={(f, handle) => (
        <div className="flex items-center pb-px">
          {handle}
          <NavItem to={favoriteLink(base, f)} className="min-w-0 flex-1" icon={iconOf(f)} label={labelOf(f)} />
          <button
            aria-label={`Remove ${labelOf(f)} from favorites`} title="Remove from favorites"
            onClick={() => toggleFavorite(f.workspaceId, f.kind, f.targetId, f.label, false).catch((e: unknown) => toast.error(errorMessage(e)))}
            className="ml-0.5 flex h-7 w-5 shrink-0 items-center justify-center rounded text-fg-subtle opacity-0 transition hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover/row:opacity-100"
          >
            <X size={12} />
          </button>
        </div>
      )} />
    </Section>
  );
}

/** Project transfer requests waiting for an answer. */
function RequestBadge() {
  const n = useTransfers().incoming.length;
  return n ? <span aria-label={`${n} transfer requests`} className="rounded-full bg-warning px-1.5 text-[10px] font-semibold text-accent-fg tabular-nums">{n}</span> : null;
}

/** Unread chat messages sit on Inbox. */
function UnreadBadge({ of }: { of: (n: Notification) => boolean }) {
  const ws = useWorkspace();
  const [docs, setDocs] = useState<Notification[]>([]);
  const n = docs.filter(of).length;
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    return onSnapshot(
      query(collection(db, `users/${uid}/notifications`), where('workspaceId', '==', ws.workspace.id), where('readAt', '==', null), limit(100)),
      (s) => setDocs(s.docs.map((d) => d.data() as Notification)),
      () => setDocs([]),
    );
  }, [ws.workspace.id]);
  return n ? <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold text-accent-fg tabular-nums">{n >= 100 ? '99+' : n}</span> : null;
}

function ConnectionStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  if (online) return null;
  return (
    <div role="status" className="mx-1 mb-1 flex items-center gap-2 rounded-md bg-warning/10 px-2 py-1.5 text-xs text-warning">
      <WifiOff size={13} /> Offline — changes will sync when you reconnect
    </div>
  );
}

/** A workspace's logo in the switcher list, read from its own document. */
function MembershipLogo({ id, name }: { id: string; name: string }) {
  const w = useLiveDoc<Workspace>(doc(db, `workspaces/${id}`), (_, d) => d as unknown as Workspace, [id]).data;
  return <WorkspaceLogo name={w?.name ?? name} logoUrl={w?.settings?.logoUrl} size={16} />;
}

function WorkspaceSwitcher() {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const user = useSession((s) => s.user);
  const memberships = useMemberships().data;
  const startTour = useStartTour();
  const item = 'flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-base outline-none data-[highlighted]:bg-hover';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger data-tour="workspace" className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-hover">
        <WorkspaceLogo name={ws.workspace.name} logoUrl={ws.workspace.settings?.logoUrl} size={20} />
        <span className="flex-1 truncate font-semibold">{ws.workspace.name}</span>
        <ChevronDown size={14} className="text-fg-subtle" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} className="z-50 w-60 animate-in rounded-lg bg-elevated p-1 shadow-pop">
          <div className="px-2 py-1.5 text-xs text-fg-subtle">{user?.email}</div>
          {memberships.map((m) => (
            <DropdownMenu.Item key={m.id} onSelect={() => navigate(`/${m.id}`)} className={item}>
              <MembershipLogo id={m.id} name={m.name} />
              <span className="truncate">{m.name}</span>
              {m.id === ws.workspace.id && <span className="ml-auto text-xs text-fg-subtle">current</span>}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item onSelect={() => navigate('/')} className={item}><LayoutGrid size={14} />Manage workspaces</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => navigate('/onboarding?new=1')} className={item}><Plus size={14} />Create or join workspace</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => navigate('/profile')} className={item}>
            {user && <Avatar id={user.uid} name={user.displayName ?? '?'} photoURL={user.photoURL} size={16} />}Your profile
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={startTour} className={item}><BookOpen size={14} />Take the tour</DropdownMenu.Item>
          {googleSignIn && <DropdownMenu.Item onSelect={() => void signOut()} className={item}><LogOut size={14} />Sign out</DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
