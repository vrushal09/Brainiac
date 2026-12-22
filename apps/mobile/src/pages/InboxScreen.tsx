import {
  canAccessChat,
  dmChatId,
  ROLE_LABEL,
  teamChatId,
  WORKSPACE_CHAT,
} from '@yg/domain';
import {
  ChevronRight,
  Hash,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  MobileAvatar,
  ProjectBadge,
} from '@/components/MobilePrimitives';
import {
  useMobileNotifications,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { useMobileSession } from '@/stores/session';

export function InboxScreen() {
  const ws = useMobileWorkspace();
  const user = useMobileSession((s) => s.user)!;
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const notifications = useMobileNotifications(user.uid);

  // Support push deep-link `?chat=...`
  const jumpChat = params.get('chat');
  useEffect(() => {
    if (!jumpChat) return;
    navigate(`/${ws.workspace.id}/inbox/chat/${encodeURIComponent(jumpChat)}`, {
      replace: true,
    });
  }, [jumpChat, navigate, ws.workspace.id]);

  const unreadChatIds = useMemo(
    () =>
      new Set(
        notifications.data
          .filter((n) => n.workspaceId === ws.workspace.id && n.chatId && !n.readAt)
          .map((n) => n.chatId!),
      ),
    [notifications.data, ws.workspace.id],
  );

  const accessibleProjects = useMemo(
    () => ws.teams.filter((t) => canAccessChat(teamChatId(t.id), ws.me, t)),
    [ws.teams, ws.me],
  );

  const teammates = useMemo(
    () =>
      ws.members
        .filter((m) => m.userId !== user.uid)
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [ws.members, user.uid],
  );

  const openChat = (chatId: string) => {
    void haptic('light');
    navigate(`/${ws.workspace.id}/inbox/chat/${encodeURIComponent(chatId)}`);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <div className="space-y-5">
          {/* Workspace Channel */}
          <section className="space-y-1.5">
            <h2 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
              Workspace Channel
            </h2>
            <button
              type="button"
              onClick={() => openChat(WORKSPACE_CHAT)}
              className="flex w-full items-center gap-3 rounded-2xl border border-border bg-elevated p-3.5 text-left active:scale-[0.99]"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                <Hash size={19} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-fg">{ws.workspace.name}</p>
                <p className="text-xs text-fg-muted">
                  Everyone in workspace · {ws.members.length}{' '}
                  {ws.members.length === 1 ? 'member' : 'members'}
                </p>
              </div>
              {unreadChatIds.has(WORKSPACE_CHAT) && (
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
              )}
              <ChevronRight size={17} className="shrink-0 text-fg-subtle" />
            </button>
          </section>

          {/* Project Channels */}
          {accessibleProjects.length > 0 && (
            <section className="space-y-1.5">
              <h2 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
                Project Channels ({accessibleProjects.length})
              </h2>
              <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-elevated">
                {accessibleProjects.map((proj) => {
                  const cid = teamChatId(proj.id);
                  return (
                    <button
                      key={cid}
                      type="button"
                      onClick={() => openChat(cid)}
                      className="flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-hover"
                    >
                      <ProjectBadge project={proj} size={32} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-fg">{proj.name}</p>
                        <p className="font-mono text-[11px] text-fg-subtle">#{proj.key.toLowerCase()}</p>
                      </div>
                      {unreadChatIds.has(cid) && (
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
                      )}
                      <ChevronRight size={16} className="shrink-0 text-fg-subtle" />
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Direct Messages */}
          <section className="space-y-1.5">
            <h2 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
              Direct Messages ({teammates.length})
            </h2>
            {teammates.length === 0 ? (
              <p className="rounded-2xl border border-border bg-elevated p-4 text-xs text-fg-muted">
                You are the only member in this workspace so far.
              </p>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-elevated">
                {teammates.map((m) => {
                  const cid = dmChatId(user.uid, m.userId);
                  return (
                    <button
                      key={cid}
                      type="button"
                      onClick={() => openChat(cid)}
                      className="flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-hover"
                    >
                      <MobileAvatar
                        id={m.userId}
                        name={m.displayName}
                        photoURL={m.photoURL}
                        size={36}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-fg">{m.displayName}</p>
                        <p className="truncate text-xs text-fg-muted">{ROLE_LABEL[m.role]}</p>
                      </div>
                      {unreadChatIds.has(cid) && (
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
                      )}
                      <ChevronRight size={16} className="shrink-0 text-fg-subtle" />
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
