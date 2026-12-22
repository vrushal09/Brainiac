import { atLeast, canAccessChat, parseChatId } from '@yg/domain';
import { ArrowLeft, AtSign, Hash, Loader2, Paperclip, Send } from 'lucide-react';
import Markdown from 'react-markdown';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import { MobileAvatar, MobileEmpty, ProjectBadge } from '@/components/MobilePrimitives';
import {
  markAllWorkspaceNotificationsRead,
  sendMobileChatMessage,
  useMobileChatMessages,
  useMobileNotifications,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { cn, timeAgo } from '@/lib/utils';
import { useMobileSession } from '@/stores/session';

export function ChatThreadScreen() {
  const { chatId: rawChatId = '' } = useParams();
  const chatId = decodeURIComponent(rawChatId);
  const ws = useMobileWorkspace();
  const user = useMobileSession((s) => s.user)!;
  const navigate = useNavigate();

  const parsed = parseChatId(chatId);
  const team = parsed?.kind === 'team' ? ws.teamById.get(parsed.teamId) : null;
  const allowed = Boolean(parsed && canAccessChat(chatId, ws.me, team));

  const messages = useMobileChatMessages(ws.workspace.id, allowed ? chatId : null);
  const notifications = useMobileNotifications(user.uid);

  const [draft, setDraft] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [showMentions, setShowMentions] = useState(false);
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Mark unread notifications for this chat thread as read automatically
  const unreadForThread = useMemo(
    () =>
      notifications.data.filter(
        (n) => n.workspaceId === ws.workspace.id && n.chatId === chatId && !n.readAt,
      ),
    [notifications.data, ws.workspace.id, chatId],
  );

  useEffect(() => {
    if (unreadForThread.length > 0) {
      void markAllWorkspaceNotificationsRead(user.uid, unreadForThread);
    }
  }, [unreadForThread, user.uid]);

  const lastId = messages.data[messages.data.length - 1]?.id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [lastId]);

  const participants = useMemo(
    () => ws.members.filter((m) => canAccessChat(chatId, m, team)),
    [ws.members, chatId, team],
  );

  if (!parsed || !allowed) {
    return <Navigate to={`/${ws.workspace.id}/inbox`} replace />;
  }

  const dmOtherId = parsed.kind === 'dm' ? parsed.userIds.find((id) => id !== user.uid) : undefined;
  const dmOther = dmOtherId ? ws.memberById.get(dmOtherId) : undefined;

  const title =
    parsed.kind === 'workspace'
      ? ws.workspace.name
      : parsed.kind === 'team'
        ? team?.name ?? 'Project Chat'
        : dmOther?.displayName ?? 'Direct Message';

  const subtitle =
    parsed.kind === 'dm'
      ? dmOther?.email ?? 'Direct message'
      : `${participants.length} ${participants.length === 1 ? 'member' : 'members'}`;

  const canSend = !ws.workspace.pausedAt && atLeast(ws.me.role, 'guest');

  const insertMention = (memberId: string, displayName: string) => {
    setMentions((prev) => (prev.includes(memberId) ? prev : [...prev, memberId]));
    setDraft((cur) => `${cur.replace(/@$/, '')}@${displayName} `);
    setShowMentions(false);
  };

  const handleSend = async () => {
    const body = draft.trim();
    if (!body || sending || !canSend) return;
    setSending(true);
    try {
      await sendMobileChatMessage(ws, chatId, body, mentions);
      void haptic('light');
      setDraft('');
      setMentions([]);
      setShowMentions(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-dvh flex-col bg-bg pt-safe pb-safe">
      {/* Header */}
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border bg-panel px-3">
        <button
          type="button"
          aria-label="Back to Inbox"
          onClick={() => navigate(`/${ws.workspace.id}/inbox`)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl hover:bg-hover active:scale-[0.95]"
        >
          <ArrowLeft size={20} />
        </button>

        {parsed.kind === 'workspace' ? (
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
            <Hash size={17} />
          </span>
        ) : parsed.kind === 'team' && team ? (
          <ProjectBadge project={team} size={32} />
        ) : (
          <MobileAvatar
            id={dmOther?.userId ?? 'dm'}
            name={title}
            photoURL={dmOther?.photoURL}
            size={34}
          />
        )}

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-bold text-fg">{title}</h1>
          <p className="truncate text-[11px] text-fg-subtle">{subtitle}</p>
        </div>
      </header>

      {/* Messages */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {!messages.loading && messages.data.length === 0 ? (
          <MobileEmpty
            icon={<Hash size={22} />}
            title="Start the conversation"
            body="Messages sent here sync immediately with Brainiac PC."
          />
        ) : (
          messages.data.map((m) => {
            if (m.deletedAt) {
              return (
                <p key={m.id} className="text-center text-xs italic text-fg-subtle">
                  Message withdrawn
                </p>
              );
            }
            const isMe = m.authorId === user.uid;
            const sender = ws.memberById.get(m.authorId);
            const authorName = sender?.displayName ?? 'Teammate';

            if (isMe) {
              return (
                <div key={m.id} className="flex flex-col items-end">
                  <div className="max-w-[84%] rounded-2xl rounded-br-sm bg-accent px-4 py-2.5 text-[15px] leading-relaxed text-accent-fg shadow-2xs selectable">
                    <p className="whitespace-pre-wrap">{m.body}</p>
                    {m.file && (
                      <div className="mt-1.5 flex items-center gap-1.5 rounded-lg bg-black/10 px-2.5 py-1 text-xs">
                        <Paperclip size={12} />
                        <span className="truncate">{m.file.name}</span>
                      </div>
                    )}
                  </div>
                  <span className="mt-1 px-1 text-[11px] text-fg-subtle">{timeAgo(m.createdAt)}</span>
                </div>
              );
            }

            return (
              <div key={m.id} className="flex items-start gap-2.5">
                <MobileAvatar
                  id={m.authorId}
                  name={authorName}
                  photoURL={sender?.photoURL}
                  size={30}
                  className="mt-0.5"
                />
                <div className="max-w-[84%] rounded-2xl rounded-tl-sm border border-border bg-elevated px-3.5 py-2.5 shadow-2xs">
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-xs font-semibold text-fg">{authorName}</span>
                    <span className="text-[11px] text-fg-subtle">{timeAgo(m.createdAt)}</span>
                  </div>
                  <div className="prose-yg text-[15px]">
                    <Markdown remarkPlugins={[remarkGfm]}>{m.body}</Markdown>
                  </div>
                  {m.file && (
                    <div className="mt-1.5 flex items-center gap-1.5 rounded-lg bg-hover px-2.5 py-1 text-xs text-fg-muted">
                      <Paperclip size={12} />
                      <span className="truncate">{m.file.name}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* @Mention Quick Strip */}
      {showMentions && participants.length > 1 && (
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-t border-border bg-bg-subtle px-3 py-2">
          {participants
            .filter((p) => p.userId !== user.uid)
            .map((p) => (
              <button
                key={p.userId}
                type="button"
                onClick={() => insertMention(p.userId, p.displayName)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-elevated px-2.5 py-1 text-xs font-medium text-fg"
              >
                <MobileAvatar
                  id={p.userId}
                  name={p.displayName}
                  photoURL={p.photoURL}
                  size={16}
                />
                @{p.displayName}
              </button>
            ))}
        </div>
      )}

      {/* Composer */}
      <footer className="shrink-0 border-t border-border bg-panel px-3 py-2.5">
        {!canSend ? (
          <div className="flex h-10 items-center justify-center rounded-2xl bg-bg-subtle text-xs text-fg-subtle">
            {ws.workspace.pausedAt ? 'Workspace is paused' : 'Read-only viewer role'}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex items-end gap-2"
          >
            {parsed.kind !== 'dm' && (
              <button
                type="button"
                aria-label="Mention teammate"
                onClick={() => setShowMentions((v) => !v)}
                className={cn(
                  'flex h-11 w-10 shrink-0 items-center justify-center rounded-2xl border border-border',
                  showMentions ? 'bg-accent-soft text-accent-text' : 'bg-bg-subtle text-fg-muted',
                )}
              >
                <AtSign size={17} />
              </button>
            )}
            <textarea
              rows={1}
              value={draft}
              onChange={(e) => {
                const val = e.target.value;
                setDraft(val);
                if (val.endsWith('@') && parsed.kind !== 'dm') setShowMentions(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={`Message ${parsed.kind === 'dm' ? title : `#${title}`}…`}
              className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-border bg-bg-subtle px-4 py-2.5 leading-snug text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              aria-label="Send message"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-accent text-accent-fg shadow-xs transition active:scale-[0.94] disabled:opacity-40"
            >
              {sending ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
            </button>
          </form>
        )}
      </footer>
    </div>
  );
}
