import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { doc, writeBatch } from '@brainiac/localdb/client';
import { Hash } from 'lucide-react';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { canAccessChat, dmChatId, parseChatId, teamChatId, WORKSPACE_CHAT, type Member, type Notification } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { auth, db } from '@/lib/local';
import { cn } from '@/lib/utils';
import { Avatar } from '@/components/ui/Avatar';
import { ChatThread } from './ChatThread';

/** WhatsApp-like layout: the workspace group, one group per project, and direct messages. */
export function Messages({ notifications }: { notifications: Notification[] }) {
  const ws = useWorkspace();
  const uid = auth.currentUser!.uid;
  const [params, setParams] = useSearchParams();
  const open = params.get('chat');
  const access = (chatId: string, m: Member) => {
    const ref = parseChatId(chatId);
    return canAccessChat(chatId, m, ref?.kind === 'team' ? ws.teamById.get(ref.teamId) : null);
  };
  const active = ws.members.filter((m) => !m.deactivated);
  const projects = ws.teams.filter((t) => access(teamChatId(t.id), ws.me));
  const others = active.filter((m) => m.userId !== uid).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const unread = new Set(notifications.filter((n) => n.chatId && !n.readAt).map((n) => n.chatId));
  const select = (chatId: string | null) => setParams(chatId ? { tab: 'messages', chat: chatId } : { tab: 'messages' });

  // Anything about the open conversation counts as read.
  const openUnread = notifications.filter((n) => n.chatId === open && !n.readAt).map((n) => n.id).join(',');
  useEffect(() => {
    if (!openUnread) return;
    const batch = writeBatch(db);
    openUnread.split(',').slice(0, 100).forEach((id) => batch.update(doc(db, `users/${uid}/notifications/${id}`), { readAt: Date.now() }));
    void batch.commit().catch(() => undefined);
  }, [openUnread, uid]);

  const valid = open && access(open, ws.me) ? parseChatId(open) : null;
  const project = valid?.kind === 'team' ? ws.teamById.get(valid.teamId) : undefined;
  const other = valid?.kind === 'dm' ? ws.memberById.get(valid.userIds.find((id) => id !== uid) ?? uid) : undefined;
  const people = valid ? active.filter((m) => access(open!, m)) : [];

  const row = (chatId: string, label: string, icon: React.ReactNode) => (
    <li key={chatId}>
      <button type="button" onClick={() => select(chatId)} aria-current={open === chatId}
        className={cn('flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-fg-muted hover:bg-hover hover:text-fg', open === chatId && 'bg-active font-medium text-fg')}>
        <span aria-hidden className="flex w-5 shrink-0 justify-center">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {unread.has(chatId) && <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
      </button>
    </li>
  );
  const heading = 'px-2 pb-1 pt-3 text-xs font-medium text-fg-subtle';

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Conversations" className={cn('w-full shrink-0 overflow-y-auto border-border px-2 pb-3 md:w-60 md:border-r', valid && 'hidden md:block')}>
        <h2 className={heading}>Workspace</h2>
        <ul className="space-y-px">{row(WORKSPACE_CHAT, ws.workspace.name, <Hash size={14} />)}</ul>
        {projects.length > 0 && (
          <>
            <h2 className={heading}>Projects</h2>
            <ul className="space-y-px">{projects.map((p) => row(teamChatId(p.id), p.name, <ProjectIcon project={p} size={14} />))}</ul>
          </>
        )}
        {others.length > 0 && (
          <>
            <h2 className={heading}>Direct messages</h2>
            <ul className="space-y-px">{others.map((m) => row(dmChatId(uid, m.userId), m.displayName, <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} size={18} />))}</ul>
          </>
        )}
      </nav>
      {valid ? (
        <ChatThread
          key={open} chatId={open!} people={people} onBack={() => select(null)}
          title={valid.kind === 'workspace' ? ws.workspace.name : valid.kind === 'team' ? project!.name : other?.displayName ?? 'Direct message'}
          subtitle={valid.kind === 'dm' ? undefined : `${people.length} ${people.length === 1 ? 'person' : 'people'}`}
        />
      ) : <p className="hidden flex-1 items-center justify-center text-sm text-fg-subtle md:flex">Choose a conversation</p>}
    </div>
  );
}
