import { isActiveRunStatus } from '@yg/domain';
import {
  ChevronDown,
  CircleUser,
  FileText,
  Hexagon,
  Inbox,
  WifiOff,
  Workflow,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useParams } from 'react-router';
import { WorkspaceSwitcherSheet } from '@/components/WorkspaceSwitcherSheet';
import {
  MobileWorkspaceProvider,
  useMobileAgentRuns,
  useMobileInvitations,
  useMobileNotifications,
  useMobileWorkspace,
  useMobileWorkspaceLoader,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { cn } from '@/lib/utils';
import { useMobileSession } from '@/stores/session';
import { CardSkeletonList, WorkspaceTile } from '@/components/MobilePrimitives';

export function MobileWorkspaceRoute() {
  const { workspaceId = '' } = useParams();
  const user = useMobileSession((s) => s.user);
  const setLastWs = useMobileSession((s) => s.setLastWorkspaceId);
  const state = useMobileWorkspaceLoader(workspaceId, user?.uid);

  useEffect(() => {
    if (state.status === 'ready') setLastWs(workspaceId);
  }, [state.status, workspaceId, setLastWs]);

  if (state.status === 'loading') {
    return (
      <div className="flex h-dvh flex-col bg-bg pt-safe">
        <CardSkeletonList count={5} />
      </div>
    );
  }

  if (state.status === 'missing') {
    return <Navigate to="/" replace />;
  }

  return (
    <MobileWorkspaceProvider value={state.data}>
      <WorkspaceFrame />
    </MobileWorkspaceProvider>
  );
}

function WorkspaceFrame() {
  const ws = useMobileWorkspace();
  const user = useMobileSession((s) => s.user);
  const setSheetOpen = useMobileSession((s) => s.setWorkspaceSheetOpen);
  const { pathname } = useLocation();

  const runs = useMobileAgentRuns(ws);
  const notifications = useMobileNotifications(user?.uid);
  const invitations = useMobileInvitations(user?.email);

  const [online, setOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  const base = `/${ws.workspace.id}`;
  // Hide top workspace bar & bottom tab bar on full-screen detail/thread routes so chat keyboard has 100% height
  const isFullScreenStack =
    pathname.includes('/automations/run/') ||
    pathname.includes('/inbox/chat/') ||
    /\/projects\/[^/]+/.test(pathname) ||
    /\/reports\/[^/]+/.test(pathname);

  const activeRunsCount = runs.data.filter(
    (r) => isActiveRunStatus(r.status) || r.waiting,
  ).length;
  const waitingRunsCount = runs.data.filter((r) => r.waiting).length;
  const unreadInboxCount = notifications.data.filter(
    (n) => n.workspaceId === ws.workspace.id && n.chatId && !n.readAt,
  ).length;
  const inviteCount = invitations.items.length;

  const tabs = [
    { to: `${base}/projects`, label: 'Projects', Icon: Hexagon, badge: 0, urgent: false },
    {
      to: `${base}/automations`,
      label: 'Automations',
      Icon: Workflow,
      badge: activeRunsCount,
      urgent: waitingRunsCount > 0,
    },
    {
      to: `${base}/inbox`,
      label: 'Inbox',
      Icon: Inbox,
      badge: unreadInboxCount,
      urgent: false,
    },
    { to: `${base}/reports`, label: 'Reports', Icon: FileText, badge: 0, urgent: false },
    {
      to: `${base}/account`,
      label: 'Account',
      Icon: CircleUser,
      badge: inviteCount,
      urgent: inviteCount > 0,
    },
  ] as const;

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-bg">
      {!isFullScreenStack && (
        <header className="shrink-0 border-b border-border bg-panel/95 pt-safe backdrop-blur-md">
          <div className="flex h-14 items-center justify-between gap-2 px-4">
            <button
              type="button"
              onClick={() => {
                void haptic('light');
                setSheetOpen(true);
              }}
              className="flex min-w-0 items-center gap-2.5 rounded-2xl py-1.5 pr-2.5 pl-1 transition active:scale-[0.98]"
            >
              <WorkspaceTile
                name={ws.workspace.name}
                logoUrl={ws.workspace.settings?.logoUrl}
                size={32}
              />
              <div className="min-w-0 text-left">
                <div className="flex items-center gap-1">
                  <span className="truncate text-base font-bold tracking-tight text-fg">
                    {ws.workspace.name}
                  </span>
                  <ChevronDown size={15} className="shrink-0 text-fg-subtle" />
                </div>
              </div>
            </button>

            <div className="flex shrink-0 items-center gap-2">
              {!online ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2.5 py-1 text-[11px] font-semibold text-warning">
                  <WifiOff size={12} /> Offline
                </span>
              ) : (
                <span
                  title="Connected live to Brainiac cloud & PC"
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg-subtle px-2.5 py-1 text-[11px] font-medium text-fg-muted"
                >
                  <span className="animate-pulse-dot h-2 w-2 rounded-full bg-success" />
                  Live
                </span>
              )}
            </div>
          </div>
        </header>
      )}

      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <Outlet />
      </main>

      {!isFullScreenStack && (
        <nav
          aria-label="Primary"
          className="shrink-0 bg-panel/95 pb-safe backdrop-blur-md"
          style={{ boxShadow: 'var(--shadow-tab)' }}
        >
          <div className="grid h-16 grid-cols-5 px-1">
            {tabs.map(({ to, label, Icon, badge, urgent }) => (
              <NavLink
                key={to}
                to={to}
                onClick={() => void haptic('light')}
                className={({ isActive }) =>
                  cn(
                    'relative flex flex-col items-center justify-center gap-1 rounded-xl transition-colors',
                    isActive ? 'text-accent-text' : 'text-fg-subtle hover:text-fg-muted',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <div
                      className={cn(
                        'relative flex h-7 w-12 items-center justify-center rounded-full transition-colors',
                        isActive && 'bg-accent-soft',
                      )}
                    >
                      <Icon size={19} strokeWidth={isActive ? 2.3 : 1.9} />
                      {badge > 0 && (
                        <span
                          className={cn(
                            'absolute -top-1 right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums',
                            urgent
                              ? 'bg-warning text-black'
                              : 'bg-accent text-accent-fg',
                          )}
                        >
                          {badge > 99 ? '99+' : badge}
                        </span>
                      )}
                    </div>
                    <span className={cn('text-[11px]', isActive ? 'font-semibold' : 'font-medium')}>
                      {label}
                    </span>
                  </>
                )}
              </NavLink>
            ))}
          </div>
        </nav>
      )}

      <WorkspaceSwitcherSheet currentWorkspaceId={ws.workspace.id} />
    </div>
  );
}
