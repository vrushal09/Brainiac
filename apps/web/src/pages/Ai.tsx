import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FolderOpen, Plus, RefreshCw, Square, UserPlus } from 'lucide-react';
import { AGENT_EFFORTS, type AgentEffort, type DesktopAccount, type DesktopPermission, type DesktopSession } from '@yg/domain';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { cn, timeAgo } from '@/lib/utils';
import { useAi } from '@/stores/ai';
import { Button } from '@/components/ui/Button';
import { DictateButton } from '@/components/chat/DictateButton';
import { MessageActions } from '@/components/chat/MessageActions';
import { EmptyState, Spinner } from '@/components/ui/misc';

const MODELS = [
  { id: '', label: 'Default model' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
];
const PERMISSIONS: { id: DesktopPermission; label: string }[] = [
  { id: 'plan', label: 'Read only' },
  { id: 'edit', label: 'Edit files' },
  { id: 'full', label: 'Edit and run commands' },
];
const selectCls = 'h-7 rounded-md border border-border bg-bg px-1.5 text-sm outline-none focus:border-accent disabled:opacity-50';
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Claude Code on this PC: pick an account and a session, or start one in a project folder. Desktop app only. */
export function AiPage() {
  if (!desktop) return <Navigate to=".." replace />;
  return <Chat />;
}

function Chat() {
  const ai = useAi();
  const [accounts, setAccounts] = useState<DesktopAccount[] | null>(null);
  const [sessions, setSessions] = useState<DesktopSession[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const end = useRef<HTMLDivElement>(null);

  const fail = useCallback((e: unknown) => setLoadError(errorMessage(e)), []);
  const reload = useCallback(() => {
    setLoadError(null);
    desktop!.sessions(useAi.getState().accountId).then(setSessions, fail);
  }, [fail]);

  useEffect(() => { desktop!.accounts().then(setAccounts, (e: unknown) => { setAccounts([]); fail(e); }); }, [fail]);
  // Refresh the list when the account changes and when a turn ends (a new session appears, or moves to the top).
  useEffect(() => { if (!ai.busy) reload(); }, [ai.accountId, ai.busy, reload]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [ai.messages.length]);
  // "Work on this" from an issue: a new session with the task already written, not yet sent.
  useEffect(() => {
    const prompt = (location.state as { prompt?: string } | null)?.prompt;
    if (!prompt || useAi.getState().busy) return;
    void useAi.getState().open(null, useAi.getState().folder);
    setDraft(prompt);
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);

  const folders = [...new Set([...picked, ...(ai.folder ? [ai.folder] : []), ...sessions.map((s) => s.folder)])];
  const current = sessions.find((s) => s.id === ai.sessionId);
  const ready = !!accounts?.length && !!(ai.sessionId || ai.folder);

  const pickFolder = async () => {
    const folder = await desktop!.pickFolder().catch((e: unknown) => { fail(e); return null; });
    if (folder) { setPicked((p) => [folder, ...p]); ai.set({ folder }); }
  };
  const send = async () => {
    const prompt = draft.trim();
    if (!prompt || !ready) return;
    setDraft('');
    if (!(await ai.send(prompt))) setDraft(prompt);
  };

  if (!accounts) return <div className="flex h-full items-center justify-center"><Spinner /></div>;

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-panel" aria-label="Sessions">
        <div className="space-y-1.5 border-b border-border p-2">
          <div className="flex gap-1">
            <select aria-label="Claude account" className={cn(selectCls, 'min-w-0 flex-1')} value={ai.accountId} disabled={ai.busy}
              onChange={(e) => { ai.set({ accountId: e.target.value }); void ai.open(null, null); setSessions([]); }}>
              {!accounts.length && <option value="default">Not signed in</option>}
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.email ?? a.organization ?? 'Claude account'}{a.plan ? ` (${a.plan})` : ''}</option>)}
            </select>
            <Button size="icon" variant="ghost" aria-label="Add another account folder" title="Add another account (CLAUDE_CONFIG_DIR folder)"
              onClick={() => void desktop!.addAccountFolder().then(setAccounts, fail)}><UserPlus size={14} /></Button>
          </div>
          <div className="flex gap-1">
            <Button className="flex-1 justify-center" disabled={ai.busy} onClick={() => void ai.open(null, ai.folder)}><Plus size={14} />New session</Button>
            <Button size="icon" variant="ghost" aria-label="Refresh sessions" title="Refresh sessions" onClick={reload}><RefreshCw size={14} /></Button>
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1">
          {sessions.map((s) => (
            <li key={s.id}>
              <button disabled={ai.busy} aria-current={s.id === ai.sessionId} onClick={() => void ai.open(s.id, s.folder)}
                className={cn('w-full rounded-md px-2 py-1.5 text-left hover:bg-hover disabled:opacity-60', s.id === ai.sessionId && 'bg-hover')}>
                <span className="block truncate text-sm">{s.title}</span>
                <span className="block truncate text-xs text-fg-subtle" title={s.folder}>{folderName(s.folder)} · {timeAgo(s.updatedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col" aria-label="Conversation">
        <header className="flex min-h-11 flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
          {ai.sessionId ? (
            <span className="min-w-0 flex-1 truncate text-sm" title={ai.folder ?? undefined}>{current?.title ?? 'Session'} <span className="text-fg-subtle">in {folderName(ai.folder ?? '')}</span></span>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <select aria-label="Project folder" className={cn(selectCls, 'max-w-80')} value={ai.folder ?? ''} onChange={(e) => ai.set({ folder: e.target.value || null })}>
                <option value="">Choose a project folder</option>
                {folders.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
              <Button size="icon" variant="ghost" aria-label="Browse for a folder" title="Browse for a folder" onClick={() => void pickFolder()}><FolderOpen size={14} /></Button>
            </div>
          )}
          <select aria-label="Model" className={selectCls} value={ai.model} onChange={(e) => ai.set({ model: e.target.value })}>
            {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <select aria-label="Effort" className={selectCls} value={ai.effort} onChange={(e) => ai.set({ effort: e.target.value as AgentEffort | '' })}>
            <option value="">Default effort</option>
            {AGENT_EFFORTS.map((e) => <option key={e} value={e}>{e} effort</option>)}
          </select>
          <select aria-label="Permission" className={selectCls} value={ai.permission} onChange={(e) => ai.set({ permission: e.target.value as DesktopPermission })}>
            {PERMISSIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
          {!ai.messages.length && !ai.busy && (
            <EmptyState title={accounts.length ? 'Claude on this PC' : 'Claude Code is not signed in'}
              body={accounts.length ? 'Open a session on the left to continue it, or choose a folder and write a message.' : 'Run "claude auth login" in a terminal, then reopen this page.'} />
          )}
          <div className="mx-auto max-w-3xl space-y-3">
            {ai.messages.map((m, i) => m.role === 'tool' ? (
              <p key={i} className="truncate font-mono text-xs text-fg-subtle" title={m.text}>{m.text}</p>
            ) : (
              <div key={i} className={cn('group text-base [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-panel [&_pre]:p-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1', m.role === 'user' && 'ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-lg bg-hover px-3 py-2')}>
                {m.role === 'user' ? m.text : <><Markdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{m.text}</Markdown><MessageActions text={m.text} /></>}
              </div>
            ))}
            {ai.busy && <p className="flex items-center gap-2 text-sm text-fg-muted"><Spinner />Claude is working…</p>}
            <div ref={end} />
          </div>
        </div>

        {(ai.error || loadError) && <p role="alert" className="mx-4 mb-2 whitespace-pre-wrap rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{ai.error ?? loadError}</p>}
        <form className="flex items-end gap-2 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea ref={box} aria-label="Message to Claude" value={draft} onChange={(e) => setDraft(e.target.value)} rows={2}
            placeholder={ready ? 'Message Claude (Enter to send, Shift+Enter for a new line)' : 'Choose a session or a project folder first'}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
            className="field-sizing-content max-h-48 min-h-14 flex-1 resize-none rounded-md border border-border bg-bg p-2.5 text-base outline-none placeholder:text-fg-subtle focus:border-accent focus:ring-2 focus:ring-accent/20" />
          <DictateButton target={box} disabled={!ready} />
          {ai.busy
            ? <Button size="md" onClick={ai.stop} disabled={!ai.runId}><Square size={13} />Stop</Button>
            : <Button size="md" variant="primary" type="submit" disabled={!ready || !draft.trim()}>Send</Button>}
        </form>
      </section>
    </div>
  );
}
