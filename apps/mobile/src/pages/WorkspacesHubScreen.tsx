import { ROLE_LABEL } from '@yg/domain';
import { ChevronRight, LayoutGrid, LogOut, Mail, Moon, PauseCircle, Sun } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  CardSkeletonList,
  MobileAvatar,
  MobileEmpty,
  WorkspaceTile,
} from '@/components/MobilePrimitives';
import { InvitationCard } from '@/components/WorkspaceSwitcherSheet';
import {
  useMobileInvitations,
  useMobileMemberships,
  useMobileNotifications,
  useWorkspaceCardMeta,
  type MobileMembership,
} from '@/data/firestore-sync';
import { signOutMobile } from '@/lib/firebase';
import { haptic } from '@/lib/native';
import { cn } from '@/lib/utils';
import { useMobileSession } from '@/stores/session';

function WorkspaceHubCard({
  membership,
  unreadCount,
  onOpen,
}: {
  membership: MobileMembership;
  unreadCount: number;
  onOpen: () => void;
}) {
  const meta = useWorkspaceCardMeta(membership.workspaceId);
  const name = meta?.name ?? membership.name;
  const paused = Boolean(meta?.pausedAt);

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3.5 rounded-2xl border border-border bg-elevated p-4 text-left shadow-2xs transition active:scale-[0.985]"
    >
      <WorkspaceTile name={name} logoUrl={meta?.settings?.logoUrl} size={46} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="truncate text-base font-bold text-fg">{name}</h3>
          {paused && (
            <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-semibold text-warning">
              <PauseCircle size={10} /> Paused
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-fg-muted">
          {ROLE_LABEL[membership.role]}
          {meta?.slug ? ` · /${meta.slug}` : ''}
        </p>
      </div>
      {unreadCount > 0 && (
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-bold text-accent-fg tabular-nums">
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
      <ChevronRight size={18} className="shrink-0 text-fg-subtle" />
    </button>
  );
}

/**
 * Slack-style post-login home screen: shows all workspaces you belong to,
 * unread activity counts, and live incoming workspace invitations with Accept / Decline.
 */
export function WorkspacesHubScreen() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const user = useMobileSession((s) => s.user)!;
  const theme = useMobileSession((s) => s.theme);
  const setTheme = useMobileSession((s) => s.setTheme);
  const setLastWs = useMobileSession((s) => s.setLastWorkspaceId);

  const memberships = useMobileMemberships(user.uid);
  const invitations = useMobileInvitations(user.email);
  const notifications = useMobileNotifications(user.uid);

  const tab = params.get('tab') === 'invites' ? 'invites' : 'workspaces';
  const openWorkspace = (wsId: string) => {
    void haptic('light');
    setLastWs(wsId);
    navigate(`/${wsId}/projects`);
  };

  return (
    <div className="flex h-dvh flex-col bg-bg pt-safe pb-safe">
      {/* Top Bar */}
      <header className="flex items-center justify-between border-b border-border bg-panel px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <div>
            <h1 className="text-lg leading-tight font-bold tracking-tight">Brainiac</h1>
            <p className="max-w-48 truncate text-xs text-fg-subtle">{user.email}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Toggle theme"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-bg-subtle text-fg-muted active:scale-[0.95]"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            aria-label="Sign out"
            onClick={() => void signOutMobile()}
            className="flex h-9 items-center gap-1.5 rounded-xl border border-border bg-bg-subtle px-2.5 text-xs font-medium text-fg-muted active:scale-[0.95]"
          >
            <MobileAvatar
              id={user.uid}
              name={user.displayName ?? user.email ?? 'U'}
              photoURL={user.photoURL}
              size={22}
            />
            <LogOut size={14} />
          </button>
        </div>
      </header>

      {/* Segmented Switch: Workspaces vs Invitations */}
      <div className="border-b border-border bg-panel px-4 pb-3">
        <div className="grid grid-cols-2 rounded-2xl bg-bg-subtle p-1">
          <button
            type="button"
            onClick={() => setParams({}, { replace: true })}
            className={cn(
              'flex h-9 items-center justify-center gap-1.5 rounded-xl text-sm font-semibold transition',
              tab === 'workspaces' ? 'bg-elevated text-fg shadow-2xs' : 'text-fg-muted',
            )}
          >
            <LayoutGrid size={15} />
            Workspaces ({memberships.data.length})
          </button>
          <button
            type="button"
            onClick={() => setParams({ tab: 'invites' }, { replace: true })}
            className={cn(
              'flex h-9 items-center justify-center gap-1.5 rounded-xl text-sm font-semibold transition',
              tab === 'invites' ? 'bg-elevated text-fg shadow-2xs' : 'text-fg-muted',
            )}
          >
            <Mail size={15} />
            Invitations
            {invitations.items.length > 0 && (
              <span className="rounded-full bg-accent px-1.5 text-[11px] font-bold text-accent-fg tabular-nums">
                {invitations.items.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {tab === 'invites' ? (
          invitations.loading ? (
            <CardSkeletonList count={2} />
          ) : invitations.items.length === 0 ? (
            <MobileEmpty
              icon={<Mail size={22} />}
              title="No pending invitations"
              body="When someone invites your Google address on Brainiac PC, it pops up right here with a push notification."
            />
          ) : (
            <div className="space-y-3">
              {invitations.items.map((inv) => (
                <InvitationCard key={inv.inviteId} invite={inv} onAccepted={openWorkspace} />
              ))}
            </div>
          )
        ) : (
          <div className="space-y-4">
            {/* Always surface new invitations at the top of the Workspaces hub too */}
            {invitations.items.length > 0 && (
              <section className="space-y-2.5">
                <p className="px-1 text-xs font-semibold tracking-wider text-accent-text uppercase">
                  New Invitations ({invitations.items.length})
                </p>
                {invitations.items.map((inv) => (
                  <InvitationCard key={inv.inviteId} invite={inv} onAccepted={openWorkspace} />
                ))}
              </section>
            )}

            <section className="space-y-2.5">
              <p className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
                Your Workspaces
              </p>
              {memberships.loading ? (
                <CardSkeletonList count={3} />
              ) : memberships.data.length === 0 ? (
                <MobileEmpty
                  icon={<LayoutGrid size={22} />}
                  title="No workspaces yet"
                  body="Sign in with the same Google account on Brainiac PC to sync your workspaces, or accept an invitation above."
                />
              ) : (
                memberships.data.map((m) => {
                  const unread = notifications.data.filter(
                    (n) => n.workspaceId === m.workspaceId && !n.readAt,
                  ).length;
                  return (
                    <WorkspaceHubCard
                      key={m.workspaceId}
                      membership={m}
                      unreadCount={unread}
                      onOpen={() => openWorkspace(m.workspaceId)}
                    />
                  );
                })
              )}
            </section>

            <p className="pt-4 text-center text-xs text-fg-subtle">
              Companion mode · Workspace creation & settings are managed on Brainiac PC.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
