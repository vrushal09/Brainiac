import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { collection, doc, getDocs, limit, orderBy, query, setDoc, updateDoc } from '@brainiac/localdb/client';
import { AtSign, ChevronLeft, Download, FileText, Hash, Paperclip, SendHorizontal, Trash2, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { CHAT_PAGE, MAX_CHAT_BODY, MAX_CHAT_FILE_BYTES, MAX_CHAT_MENTIONS, sniffAttachment, type ChatMessage, type Issue, type Member } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { scopedIssueConstraints } from '@/data/issues';
import { useLiveQuery } from '@/hooks/useLive';
import { errorMessage } from '@/lib/api';
import { auth, db, uploadFile } from '@/lib/local';
import { download, rest } from '@/lib/rest';
import { cn, pastedFiles, timeAgo } from '@/lib/utils';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { ListSkeleton } from '@/components/ui/misc';

const FILE_TYPES = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.json,.mp4,.m4v,.mov,.webm';

const safeName = (name: string) => {
  const ext = /\.[A-Za-z0-9]{1,16}$/.exec(name)?.[0] ?? '';
  const stem = name.slice(0, name.length - ext.length).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, '');
  return (stem || 'file').slice(0, 120 - ext.length) + ext;
};

interface Suggestion { key: string; label: string; hint: string; insert: string }

/** One conversation: messages and the composer. `people` are the ones who can take part (and be mentioned). */
export function ChatThread({ chatId, title, subtitle, people, onBack }: {
  chatId: string; title: string; subtitle?: ReactNode; people: Member[]; onBack: () => void;
}) {
  const ws = useWorkspace();
  const wsId = ws.workspace.id;
  const uid = auth.currentUser!.uid;
  const path = `workspaces/${wsId}/chats/${chatId}/messages`;
  const { data, loading, error } = useLiveQuery<ChatMessage>(
    query(collection(db, path), orderBy('createdAt', 'desc'), limit(CHAT_PAGE)),
    (id, d) => ({ ...(d as unknown as ChatMessage), id }),
    [path],
  );
  const messages = [...data].reverse();
  const canPost = ws.can('issues.create');

  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const newest = data[0]?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [newest]);

  // "@" suggests people, "#" suggests projects and recent issues.
  const trigger = /(^|\s)([@#])([^\s@#]*)$/.exec(text.slice(0, caret));
  const mode = trigger?.[2];
  useEffect(() => {
    if (mode !== '#' || issues) return;
    const base = collection(db, `workspaces/${wsId}/issues`);
    void Promise.all(scopedIssueConstraints(ws.me, ws.teams).slice(0, 3).map((scope) => getDocs(query(base, ...scope, orderBy('updatedAt', 'desc'), limit(50)))))
      .then((pages) => setIssues(pages.flatMap((p) => p.docs.map((d) => d.data() as Issue)).filter((i) => !i.deletedAt)))
      .catch(() => setIssues([]));
  }, [mode, issues, wsId, ws.me, ws.teams]);

  const needle = (trigger?.[3] ?? '').toLowerCase();
  const linkText = (s: string) => s.replace(/[[\]]/g, '');
  const suggestions: Suggestion[] = mode === '@'
    ? people.filter((m) => m.userId !== uid && m.displayName.toLowerCase().includes(needle)).slice(0, 6)
      .map((m) => ({ key: m.userId, label: m.displayName, hint: 'person', insert: `@${m.displayName}` }))
    : mode === '#'
      ? [
        ...ws.teams.filter((p) => p.name.toLowerCase().includes(needle)).slice(0, 4)
          .map((p) => ({ key: p.id, label: p.name, hint: 'project', insert: `[${linkText(p.name)}](/${wsId}/team/${p.id})` })),
        ...(issues ?? []).filter((i) => `${i.identifier} ${i.title}`.toLowerCase().includes(needle)).slice(0, 5)
          .map((i) => ({ key: i.id, label: `${i.identifier} ${i.title}`, hint: 'issue', insert: `[${i.identifier}](/${wsId}/issue/${i.identifier})` })),
      ]
      : [];

  const apply = (s: Suggestion) => {
    const start = caret - (trigger![3]!.length + 1);
    const next = `${text.slice(0, start)}${s.insert} ${text.slice(caret)}`;
    setText(next);
    setCaret(start + s.insert.length + 1);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(start + s.insert.length + 1, start + s.insert.length + 1); });
  };
  const insert = (char: string) => {
    const at = input.current?.selectionStart ?? text.length;
    const lead = at > 0 && !/\s/.test(text[at - 1]!) ? ' ' : '';
    setText(text.slice(0, at) + lead + char + text.slice(at));
    setCaret(at + lead.length + 1);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(at + lead.length + 1, at + lead.length + 1); });
  };

  const choose = async (f: File | undefined) => {
    if (!f) return;
    if (!f.size || f.size > MAX_CHAT_FILE_BYTES) return void toast.error('Files must be under 10 MB');
    if (!sniffAttachment(new Uint8Array(await f.arrayBuffer()), f.name)) return void toast.error('That file type is not allowed. Use images, videos, PDF, Office, text, CSV or JSON.');
    setFile(f);
  };

  const send = async () => {
    const body = text.trim();
    if ((!body && !file) || busy) return;
    setBusy(true);
    try {
      let attached: ChatMessage['file'] = null;
      if (file) {
        attached = { id: crypto.randomUUID(), name: safeName(file.name), size: file.size };
        await uploadFile(`workspaces/${wsId}/chats/${chatId}/${attached.id}/${attached.name}`, file);
      }
      const message = doc(collection(db, path));
      const mentions = people.filter((m) => m.userId !== uid && body.includes(`@${m.displayName}`)).map((m) => m.userId).slice(0, MAX_CHAT_MENTIONS);
      // Not awaited: the message box clears at once.
      setDoc(message, { id: message.id, authorId: uid, body, mentions, file: attached, createdAt: Date.now(), deletedAt: null })
        .catch((e: unknown) => toast.error(`Message not sent: ${errorMessage(e)}`));
      setText('');
      setCaret(0);
      setFile(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = (m: ChatMessage) => {
    if (!confirm('Delete this message for everyone?')) return;
    updateDoc(doc(db, `${path}/${m.id}`), { body: '', mentions: [], file: null, deletedAt: Date.now() }).catch((e: unknown) => toast.error(errorMessage(e)));
  };

  return (
    <section aria-label={`Chat: ${title}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <button type="button" className="rounded p-1 text-fg-muted hover:bg-hover md:hidden" onClick={onBack} aria-label="Back to conversations"><ChevronLeft size={16} /></button>
        <h2 className="truncate font-medium">{title}</h2>
        {subtitle && <div className="ml-auto text-xs text-fg-subtle">{subtitle}</div>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {loading ? <ListSkeleton /> : error ? <p role="alert" className="text-sm text-danger">Couldn't load messages. {error.message}</p>
          : messages.length === 0 ? <p className="py-16 text-center text-sm text-fg-subtle">No messages yet</p>
            : (
              <ul className="space-y-3">
                {messages.map((m) => {
                  const author = ws.memberById.get(m.authorId);
                  const mine = m.authorId === uid;
                  return (
                    <li key={m.id} className="group flex items-start gap-2.5">
                      <Avatar id={m.authorId} name={author?.displayName ?? '?'} photoURL={author?.photoURL} size={28} />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-baseline gap-2">
                          <span className="font-medium">{author?.displayName ?? 'Former member'}</span>
                          <span className="text-xs text-fg-subtle">{timeAgo(m.createdAt)}</span>
                        </p>
                        {m.deletedAt ? <p className="text-sm italic text-fg-subtle">Message deleted</p> : (
                          <>
                            {m.body && <p className="whitespace-pre-wrap break-words"><MessageBody body={m.body} wsId={wsId} names={m.mentions.map((id) => ws.memberById.get(id)?.displayName).filter((n): n is string => !!n)} /></p>}
                            {m.file && <ChatFile wsId={wsId} chatId={chatId} message={m} />}
                            {m.applied?.map((line) => <p key={line} className="mt-1 flex items-center gap-1.5 text-xs text-fg-muted"><Zap size={11} aria-hidden />{line}</p>)}
                          </>
                        )}
                      </div>
                      {mine && !m.deletedAt && canPost && (
                        <button type="button" onClick={() => remove(m)} aria-label="Delete message" className="rounded p-1 text-fg-subtle opacity-0 hover:bg-active focus:opacity-100 group-hover:opacity-100"><Trash2 size={13} /></button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
        <div ref={end} />
      </div>
      {canPost && !chatId.startsWith('dm_') && (
        <p className="shrink-0 px-4 pb-1 text-xs text-fg-subtle">Name an issue to update it: “ENG-1 done”, “@name please take ENG-1”. Start with “task:” to create one.</p>
      )}
      {canPost ? (
        <form className="relative shrink-0 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          {suggestions.length > 0 && (
            <ul aria-label="Suggestions" className="absolute bottom-full left-3 z-10 mb-1 w-80 max-w-[calc(100%-24px)] rounded-lg bg-elevated p-1 shadow-pop">
              {suggestions.map((s) => (
                <li key={`${s.hint}-${s.key}`}>
                  <button type="button" onMouseDown={(e) => { e.preventDefault(); apply(s); }} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hover">
                    <span className="min-w-0 flex-1 truncate">{s.label}</span><span className="text-xs text-fg-subtle">{s.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {file && (
            <p className="mb-2 inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm">
              <Paperclip size={13} />{file.name}
              <button type="button" aria-label="Remove file" onClick={() => setFile(null)} className="text-fg-subtle hover:text-fg"><X size={13} /></button>
            </p>
          )}
          <textarea
            ref={input} rows={2} value={text} maxLength={MAX_CHAT_BODY} aria-label="Message" placeholder="Write a message…"
            onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              const pasted = pastedFiles(e.clipboardData);
              if (!pasted.length) return;
              e.preventDefault();
              void choose(pasted[0]);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (suggestions[0]) apply(suggestions[0]); else void send();
            }}
            className="w-full resize-none rounded-md border border-border bg-bg px-3 py-2 text-base outline-none focus:border-border-strong"
          />
          <div className="mt-1 flex items-center gap-1">
            <Button size="icon" variant="ghost" aria-label="Mention a person" title="Mention a person (@)" onClick={() => insert('@')}><AtSign size={14} /></Button>
            <Button size="icon" variant="ghost" aria-label="Mention an issue or project" title="Mention an issue or project (#)" onClick={() => insert('#')}><Hash size={14} /></Button>
            <Button size="icon" variant="ghost" aria-label="Attach a file" title="Attach an image or document" onClick={() => picker.current?.click()}><Paperclip size={14} /></Button>
            <input ref={picker} type="file" hidden accept={FILE_TYPES} aria-label="Choose a file" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
            <Button type="submit" variant="primary" className="ml-auto" disabled={busy || (!text.trim() && !file)}><SendHorizontal size={14} />{busy ? 'Sending…' : 'Send'}</Button>
          </div>
        </form>
      ) : <p className="shrink-0 border-t border-border p-3 text-sm text-fg-subtle">You can read this chat but not post in it.</p>}
    </section>
  );
}

/** Plain text with issue/project links (in this workspace only), web links and highlighted mentions. */
function MessageBody({ body, wsId, names }: { body: string; wsId: string; names: string[] }) {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = body.split(new RegExp(`(\\[[^\\]\\n]+\\]\\([^)\\s]+\\)|https?://[^\\s]+${names.map((n) => `|@${escape(n)}`).join('')})`, 'g'));
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
        if (link) {
          return link[2]!.startsWith(`/${wsId}/`)
            ? <Link key={i} to={link[2]!} className="rounded bg-accent-soft px-1 font-medium text-accent-text hover:underline">{link[1]}</Link>
            : part;
        }
        if (part.startsWith('@')) return <span key={i} className="font-medium text-accent-text">{part}</span>;
        return <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="text-accent-text underline">{part}</a>;
      })}
    </>
  );
}

/** Files are fetched with the user's credentials; images preview from a blob URL (no public URLs exist). */
function ChatFile({ wsId, chatId, message }: { wsId: string; chatId: string; message: ChatMessage }) {
  const file = message.file!;
  const url = `/workspaces/${wsId}/chats/${chatId}/messages/${message.id}/file`;
  const image = /\.(png|jpe?g|gif|webp)$/i.test(file.name);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!image) return;
    let done = false;
    let objectUrl: string | null = null;
    rest(url).then((r) => r.blob()).then((b) => {
      if (done) return;
      objectUrl = URL.createObjectURL(b);
      setSrc(objectUrl);
    }, () => undefined);
    return () => { done = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url, image]);
  const save = async () => {
    try {
      const r = await rest(url);
      download(file.name, await r.blob(), r.headers.get('Content-Type') ?? 'application/octet-stream');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="mt-1">
      {src && <img src={src} alt={file.name} className="mb-1 max-h-64 max-w-full rounded-md border border-border" />}
      <button type="button" onClick={() => void save()} aria-label={`Download ${file.name}`} className={cn('inline-flex items-center gap-2 rounded-md border border-border bg-elevated px-2 py-1 text-sm hover:bg-hover')}>
        <FileText size={13} />{file.name}<Download size={13} className="text-fg-subtle" />
      </button>
    </div>
  );
}
