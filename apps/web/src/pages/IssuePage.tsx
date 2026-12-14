import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { collection, limit, query, where } from '@yg/localdb/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, Link2, Maximize2, Minimize2, Plus, SquareTerminal } from 'lucide-react';
import { toast } from 'sonner';
import { parseIdentifier, PRIORITY_LABEL, type Issue } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { addComment, useActivity, useComments, useSubIssues } from '@/data/issues';
import { useLiveQuery } from '@/hooks/useLive';
import { useShortcut } from '@/hooks/useShortcuts';
import { db } from '@/lib/local';
import { desktop, webOrigin } from '@/lib/desktop';
import { useProviders } from '@/stores/providers';
import { errorMessage } from '@/lib/api';
import { cn, modKey, timeAgo } from '@/lib/utils';
import { useUi } from '@/stores/ui';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { StatusIcon } from '@/components/ui/icons';
import { CustomFieldRows } from '@/components/issue/CustomFields';
import { Attachments, MarkdownImage, useImportedFiles } from '@/components/issue/Attachments';
import { AssigneePicker, DueDatePicker, LabelPicker, PriorityPicker, StatusPicker, usePatchIssue } from '@/components/issue/properties';
import { RecordRecent } from '@/data/recents';
import { IssueAgentPanel } from '@/components/agents/IssueAgentPanel';
import { OwnAiBadge } from '@/components/agents/AiBadge';
import { RunChat } from '@/components/agents/RunChat';
import { RepoGate } from '@/components/agents/RepoGate';
import { useIssueRuns } from '@/data/agents';

/** History written before the app was renamed stores the old name. */
const currentName = (stored?: string) => stored?.replace(/^vBot\b/, 'Brainiac');

export function useIssueByIdentifier(identifier: string | undefined) {
  const ws = useWorkspace();
  const parsed = identifier ? parseIdentifier(identifier) : null;
  const team = parsed ? ws.teams.find((t) => t.key === parsed.teamKey) : undefined;
  const ident = parsed ? `${parsed.teamKey}-${parsed.number}` : '';
  const res = useLiveQuery<Issue>(
    team
      ? query(collection(db, `workspaces/${ws.workspace.id}/issues`), where('teamId', '==', team.id), where('teamPrivate', '==', team.private), where('identifier', '==', ident), limit(1))
      : null,
    (id, d) => ({ ...(d as unknown as Issue), id }),
    [ws.workspace.id, team?.id, ident],
  );
  return { issue: res.data[0] ?? null, loading: res.loading && !!team, error: res.error };
}

/** The issue as a side panel over the page behind it. `backTo` is where closing it goes. */
export function IssuePanel({ identifier, backTo }: { identifier: string; backTo: string }) {
  const navigate = useNavigate();
  const { issue, loading } = useIssueByIdentifier(identifier);
  const [wide, setWide] = useState(false);
  const close = () => navigate(backTo, { replace: true });
  // Escape in a field only leaves the field, so a half-written comment isn't lost.
  useShortcut('Escape', (e) => {
    const el = e.target as HTMLElement;
    if (el.matches('input, textarea, select, [contenteditable="true"]')) el.blur();
    else close();
  }, { top: true });

  const controls = (
    <>
      <Button size="icon" variant="ghost" onClick={close} aria-label="Close panel" title="Close (Esc)"><ArrowRight size={15} /></Button>
      <Button size="icon" variant="ghost" onClick={() => setWide((w) => !w)} className="hidden md:inline-flex" aria-label={wide ? 'Narrow panel' : 'Widen panel'}>
        {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
      </Button>
    </>
  );
  return (
    <aside data-panel aria-label="Issue details" className={cn('yg-slide absolute inset-y-0 right-0 z-30 flex w-full flex-col border-l border-border bg-bg shadow-pop', !wide && 'md:w-[min(760px,75%)]')}>
      {issue ? <RepoGate teamId={issue.teamId}><IssueDetail key={issue.id} issue={issue} controls={controls} /></RepoGate> : (
        <>
          <header className="flex h-11 shrink-0 items-center gap-1 px-3">{controls}</header>
          {loading
            ? <div className="flex flex-1 items-center justify-center"><Spinner /></div>
            : <EmptyState title="Issue not found" body="It may have been deleted, moved, or you may not have access to it." action={<Button onClick={close}>Close</Button>} />}
        </>
      )}
    </aside>
  );
}

function IssueDetail({ issue, controls }: { issue: Issue; controls: React.ReactNode }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const provider = useProviders((s) => s.data?.selected);
  const loadProviders = useProviders((s) => s.load);
  useEffect(() => { void loadProviders(); }, [loadProviders]);
  const patch = usePatchIssue();
  const team = ws.teamById.get(issue.teamId);
  const parent = useIssueById(issue.parentId);
  const canEdit = ws.can('issues.update');
  // The agent's chat takes over the panel until "Back to the task".
  const [chatId, setChatId] = useState<string | null>(null);
  const runs = useIssueRuns(ws, issue);
  const chatRun = runs.data.find((r) => r.id === chatId);
  const [picker, setPicker] = useState<null | 'status' | 'priority' | 'assignee' | 'label' | 'project'>(null);
  useShortcut('s', () => canEdit && setPicker('status'), { top: true });
  useShortcut('p', () => canEdit && setPicker('priority'), { top: true });
  useShortcut('a', () => canEdit && setPicker('assignee'), { top: true });
  useShortcut('l', () => canEdit && setPicker('label'), { top: true });
  const ctl = (k: NonNullable<typeof picker>) => ({ open: picker === k ? true : undefined, onOpenChange: (o: boolean) => setPicker(o ? k : null) });
  const locked = !canEdit && 'pointer-events-none opacity-80';

  const copyLink = async () => {
    await navigator.clipboard.writeText(`${webOrigin()}/${ws.workspace.id}/issue/${issue.identifier}`);
    toast.success('Link copied');
  };

  if (chatRun) {
    return (
      <>
        <header className="flex h-11 shrink-0 items-center gap-1 px-3">
          {controls}
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setChatId(null)}><ArrowLeft size={14} />Back to the task</Button>
        </header>
        <div className="min-h-0 flex-1 border-t border-border"><RunChat key={chatRun.id} run={chatRun} issue={issue} /></div>
      </>
    );
  }

  return (
    <>
      <RecordRecent kind="issue" targetId={issue.id} label={`${issue.identifier} ${issue.title}`} />
      <header className="flex h-11 shrink-0 items-center gap-1 px-3">
        {controls}
        <div className="ml-auto flex items-center gap-1">
          {desktop && provider === 'claude' && (
            <Button size="sm" variant="ghost" onClick={() => navigate(`/${ws.workspace.id}/ai`, { state: { prompt: `Work on ${issue.identifier}: ${issue.title}\n\n${issue.description}`.trim() } })}>
              <SquareTerminal size={14} />Work on this with Claude
            </Button>
          )}
          <Button size="icon" variant="ghost" onClick={copyLink} aria-label="Copy link"><Link2 size={15} /></Button>
          {canEdit && (
            <Button size="sm" variant="ghost" onClick={() => patch(issue, { archivedAt: issue.archivedAt ? null : Date.now() })}>
              {issue.archivedAt ? <ArchiveRestore size={14} /> : <Archive size={14} />}
              {issue.archivedAt ? 'Restore' : 'Archive'}
            </Button>
          )}
        </div>
      </header>
      {issue.archivedAt && <div className="border-y border-border bg-warning/10 px-6 py-1.5 text-sm text-warning">This issue is archived.</div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5 pt-3 pb-10 sm:px-8">
          <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1.5 text-sm text-fg-subtle">
            <Link to={`/${ws.workspace.id}/team/${team?.id}`} className="truncate hover:text-fg">{team?.name}</Link>
            <span>›</span>
            {parent && (
              <>
                <Link to={`/${ws.workspace.id}/issue/${parent.identifier}`} className="font-mono text-xs hover:text-fg">{parent.identifier}</Link>
                <span>›</span>
              </>
            )}
            <span className="font-mono text-xs text-fg-muted">{issue.identifier}</span><OwnAiBadge issue={issue} />
          </nav>
          <EditableTitle issue={issue} disabled={!canEdit} />
          <div className={cn('mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border pb-3', locked)} role="group" aria-label="Properties">
            <StatusPicker issue={issue} {...ctl('status')} trigger={<StatusChip issue={issue} />} />
            <PriorityPicker issue={issue} withLabel {...ctl('priority')} />
            <AssigneePicker issue={issue} withLabel {...ctl('assignee')} />
            <DueDatePicker issue={issue} field="startDate" withLabel />
            <DueDatePicker issue={issue} withLabel />
          </div>
          <EditableDescription issue={issue} disabled={!canEdit} />
          <IssueAgentPanel issue={issue} canEdit={canEdit} onChat={setChatId} />
          <SubIssues issue={issue} />
          <Attachments issue={issue} canEdit={canEdit} />
          <section className="mt-8 border-t border-border pt-5" aria-label="Details">
            <h2 className="mb-3 text-sm font-medium text-fg-muted">Details</h2>
            <dl className={cn('grid grid-cols-[120px_1fr] items-center gap-y-1.5 text-sm', locked)}>
              {parent && (
                <>
                  <dt className="text-fg-subtle">Parent</dt>
                  <dd><Link to={`/${ws.workspace.id}/issue/${parent.identifier}`} className="block truncate px-1.5 hover:underline">{parent.identifier} {parent.title}</Link></dd>
                </>
              )}
              <dt className="text-fg-subtle">Labels</dt>
              <dd><LabelPicker issue={issue} {...ctl('label')} /></dd>
              <dt className="text-fg-subtle">Estimate</dt>
              <dd>
                <input
                  type="number" min={0} max={1000} step={0.5}
                  defaultValue={issue.estimate ?? ''}
                  key={issue.estimate ?? 'none'}
                  aria-label="Estimate"
                  placeholder="—"
                  onBlur={(e) => { const v = e.target.value === '' ? null : Number(e.target.value); if (v !== issue.estimate) patch(issue, { estimate: v }); }}
                  className="h-6 w-20 rounded-md bg-transparent px-1.5 hover:bg-hover focus:bg-bg focus:outline-1"
                />
              </dd>
              <CustomFieldRows issue={issue} disabled={!canEdit} />
            </dl>
            <div className="mt-3 space-y-1 text-xs text-fg-subtle">
              <p>Created {timeAgo(issue.createdAt)} by {ws.memberById.get(issue.creatorId)?.displayName ?? 'someone'}</p>
              <p>Updated {timeAgo(issue.updatedAt)}</p>
              <p className="capitalize">{issue.type}</p>
            </div>
          </section>
          <ActivityFeed issue={issue} />
        </div>
      </div>
    </>
  );
}

function StatusChip({ issue, ...props }: { issue: Issue } & React.ComponentProps<'button'>) {
  const ws = useWorkspace();
  const s = ws.statusById.get(issue.statusId);
  return (
    <button {...props} aria-label={`Status: ${s?.name ?? 'Unknown'}`} className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-sm hover:bg-hover">
      {s && <StatusIcon category={s.category} color={s.color} />}
      {s?.name ?? 'Unknown'}
    </button>
  );
}

function useIssueById(id: string | null) {
  const ws = useWorkspace();
  const { data } = useSubIssuesParentLookup(ws, id);
  return data;
}

/** Parent lookup via identifier-free query: we search loaded scoped sets by id. */
function useSubIssuesParentLookup(ws: ReturnType<typeof useWorkspace>, id: string | null) {
  const scope = ws.isAdmin ? [] : [where('teamPrivate', '==', false)];
  const res = useLiveQuery<Issue>(
    id && (ws.isAdmin || ws.me.role === 'member' || ws.me.role === 'owner')
      ? query(collection(db, `workspaces/${ws.workspace.id}/issues`), ...scope, where('id', '==', id), limit(1))
      : null,
    (i, d) => ({ ...(d as unknown as Issue), id: i }),
    [ws.workspace.id, id, ws.isAdmin],
  );
  return { data: res.data[0] ?? null };
}

function EditableTitle({ issue, disabled }: { issue: Issue; disabled: boolean }) {
  const patch = usePatchIssue();
  const [value, setValue] = useState(issue.title);
  useEffect(() => setValue(issue.title), [issue.title]);
  const save = () => {
    const v = value.trim();
    if (!v) return setValue(issue.title);
    if (v !== issue.title) patch(issue, { title: v });
  };
  return (
    <textarea
      value={value}
      disabled={disabled}
      rows={1}
      maxLength={255}
      aria-label="Title"
      onChange={(e) => setValue(e.target.value.replace(/\n/g, ''))}
      onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } if (e.key === 'Escape') { setValue(issue.title); (e.target as HTMLTextAreaElement).blur(); } }}
      className="field-sizing-content w-full resize-none bg-transparent text-2xl font-semibold leading-tight outline-none"
    />
  );
}

function EditableDescription({ issue, disabled }: { issue: Issue; disabled: boolean }) {
  const wsId = useWorkspace().workspace.id;
  const files = useImportedFiles(wsId, issue.id);
  const patch = usePatchIssue();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(issue.description);
  useEffect(() => { if (!editing) setValue(issue.description); }, [issue.description, editing]);
  const save = () => {
    setEditing(false);
    if (value !== issue.description) patch(issue, { description: value });
  };
  if (editing) {
    return (
      <div className="mt-3">
        <textarea
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); if (e.key === 'Escape') { setValue(issue.description); setEditing(false); } }}
          aria-label="Description (Markdown)"
          className="field-sizing-content min-h-32 w-full resize-none rounded-md border border-border bg-bg p-3 font-mono text-sm outline-none focus:border-accent"
        />
        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => { setValue(issue.description); setEditing(false); }}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={save}>Save <span className="kbd border-white/40 bg-transparent text-white">{modKey}↵</span></Button>
        </div>
      </div>
    );
  }
  return (
    <div
      role={disabled ? undefined : 'button'}
      tabIndex={disabled ? -1 : 0}
      onClick={() => !disabled && setEditing(true)}
      onKeyDown={(e) => { if (!disabled && e.key === 'Enter') setEditing(true); }}
      className={cn('prose-yg mt-3 min-h-16 rounded-md', !disabled && 'cursor-text hover:bg-bg-subtle')}
    >
      {issue.description ? <Markdown remarkPlugins={[remarkGfm]} components={{ img: (p) => <MarkdownImage src={typeof p.src === 'string' ? p.src : undefined} alt={p.alt} wsId={wsId} issueId={issue.id} files={files} /> }}>{issue.description}</Markdown> : <p className="text-fg-subtle">{disabled ? 'No description' : 'Add description…'}</p>}
    </div>
  );
}

function SubIssues({ issue }: { issue: Issue }) {
  const ws = useWorkspace();
  const { openCreate } = useUi();
  const { data } = useSubIssues(ws, issue.id);
  const done = data.filter((i) => i.statusCategory === 'completed').length;
  return (
    <section className="mt-8" aria-label="Sub-issues">
      <div className="mb-1 flex items-center gap-2 text-sm font-medium text-fg-muted">
        Sub-issues {data.length > 0 && <span className="text-fg-subtle">{done}/{data.length}</span>}
        {ws.can('issues.create') && (
          <button onClick={() => openCreate({ teamId: issue.teamId, parentId: issue.id, projectId: issue.projectId })} className="ml-auto rounded p-1 hover:bg-hover" aria-label="Add sub-issue">
            <Plus size={14} />
          </button>
        )}
      </div>
      {data.map((s) => {
        const st = ws.statusById.get(s.statusId);
        return (
          <Link key={s.id} to={`/${ws.workspace.id}/issue/${s.identifier}`} className="flex h-8 items-center gap-2 rounded-md px-2 text-base hover:bg-hover">
            {st && <StatusIcon category={st.category} color={st.color} />}
            <span className="font-mono text-xs text-fg-subtle">{s.identifier}</span>
            <span className="truncate">{s.title}</span>
          </Link>
        );
      })}
    </section>
  );
}

const FIELD_LABEL: Record<string, string> = {
  statusId: 'status', priority: 'priority', assigneeIds: 'assignees', labelIds: 'labels', projectId: 'project',
  cycleId: 'cycle', dueDate: 'due date', title: 'title', description: 'description', estimate: 'estimate', parentId: 'parent', startDate: 'start date',
};

function ActivityFeed({ issue }: { issue: Issue }) {
  const files = useImportedFiles(useWorkspace().workspace.id, issue.id);
  const ws = useWorkspace();
  const comments = useComments(ws.workspace.id, issue.id);
  const activity = useActivity(ws.workspace.id, issue.id);
  const [tab, setTab] = useState<'all' | 'activity' | 'comments'>('all');
  const items = useMemo(() => {
    const a = activity.data.filter((x) => x.kind !== 'commented').map((x) => ({ t: x.createdAt, k: 'a' as const, x }));
    const c = comments.data.filter((x) => !x.deletedAt).map((x) => ({ t: x.createdAt, k: 'c' as const, x }));
    return [...(tab === 'comments' ? [] : a), ...(tab === 'activity' ? [] : c)].sort((p, q) => p.t - q.t);
  }, [activity.data, comments.data, tab]);
  const describe = (field: string | null, to: unknown) => {
    if (field === 'statusId') return <>changed status to <b className="font-medium text-fg">{ws.statusById.get(String(to))?.name ?? '—'}</b></>;
    if (field === 'priority') return <>set priority to <b className="font-medium text-fg">{PRIORITY_LABEL[(to as 0) ?? 0]}</b></>;
    if (field === 'assigneeIds') return <>set assignees to <b className="font-medium text-fg">{(to as string[]).map((u) => ws.memberById.get(u)?.displayName ?? 'someone').join(', ') || 'none'}</b></>;
    if (field === 'projectId') return <>moved to project <b className="font-medium text-fg">{to ? ws.projectById.get(String(to))?.name ?? 'a project' : 'none'}</b></>;
    return <>updated {FIELD_LABEL[field ?? ''] ?? field}</>;
  };
  return (
    <section className="mt-8" aria-label="Activity">
      <div className="mb-3 flex gap-1 border-b border-border" role="tablist" aria-label="Activity filter">
        {(['all', 'activity', 'comments'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={cn('-mb-px border-b-2 px-3 py-1.5 text-sm capitalize', tab === t ? 'border-accent font-medium text-accent-text' : 'border-transparent text-fg-muted hover:text-fg')}>
            {t}
          </button>
        ))}
      </div>
      {ws.can('comments.create') && <CommentBox issue={issue} />}
      <ol className="space-y-3">
        {items.map((it) => {
          if (it.k === 'a') {
            const a = it.x;
            const who = ws.memberById.get(a.actorId);
            return (
              <li key={`a${a.id}`} className="flex items-center gap-2 pl-1 text-sm text-fg-muted">
                <Avatar id={a.actorId} name={who?.displayName ?? '?'} photoURL={who?.photoURL} size={16} />
                <span><b className="font-medium text-fg">{who?.displayName ?? (a.via === 'automation' || a.via === 'agent' ? currentName((a as { actorName?: string }).actorName) ?? (a.via === 'agent' ? 'Brainiac Agent' : 'Automation') : 'Someone')}</b>{' '}
                  {a.kind === 'created' ? 'created the issue' : a.kind === 'archived' ? 'archived the issue' : a.kind === 'restored' ? 'restored the issue' : describe(a.field, a.to)}
                  {a.via !== 'web' && a.via !== 'system' && <span className="ml-1 rounded bg-hover px-1 text-xs">via {a.via}</span>}
                </span>
                <span className="text-fg-subtle">· {timeAgo(a.createdAt)}</span>
              </li>
            );
          }
          const c = it.x;
          const who = ws.memberById.get(c.authorId);
          const automated = (c as { via?: string }).via === 'automation';
          const agent = (c as { via?: string }).via === 'agent';
          return (
            <li key={`c${c.id}`} className="rounded-lg border border-border bg-elevated p-3">
              <div className="mb-1 flex items-center gap-2 text-sm">
                <Avatar id={c.authorId} name={who?.displayName ?? '?'} photoURL={who?.photoURL} size={18} />
                <span className="font-medium">{who?.displayName ?? (automated ? currentName(c.authorName) : c.authorName) ?? (automated ? 'Brainiac Automation' : 'Former member')}</span>
                {automated && <span className="rounded bg-hover px-1 text-xs text-fg-muted">automation</span>}
                {agent && <span className="rounded bg-hover px-1 text-xs text-fg-muted">agent</span>}
                <span className="text-fg-subtle">{timeAgo(c.createdAt)}{c.editedAt ? ' · edited' : ''}</span>
              </div>
              <div className="prose-yg"><Markdown remarkPlugins={[remarkGfm]} components={{ img: (p) => <MarkdownImage src={typeof p.src === 'string' ? p.src : undefined} alt={p.alt} wsId={ws.workspace.id} issueId={issue.id} files={files} /> }}>{c.body.replace(/@\[([^\]]+)\]\([^)]+\)/g, '**@$1**')}</Markdown></div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function CommentBox({ issue }: { issue: Issue }) {
  const ws = useWorkspace();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [mention, setMention] = useState<string | null>(null);
  const submit = async () => {
    if (!body.trim() || busy) return;
    const text = body.trim();
    setBusy(true);
    setBody(''); // optimistic: the comment appears via latency-compensated listener
    try {
      await addComment(ws, issue, text);
    } catch (e) {
      setBody(text);
      toast.error(`Couldn't comment: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const matches = mention !== null ? ws.members.filter((m) => m.displayName.toLowerCase().includes(mention.toLowerCase())).slice(0, 6) : [];
  return (
    <div className="relative mb-4 rounded-lg border border-border bg-elevated focus-within:border-accent">
      <textarea
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          const m = /@(\w{0,20})$/.exec(e.target.value.slice(0, e.target.selectionStart));
          setMention(m ? m[1]! : null);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}
        placeholder="Leave a comment… (@ to mention, Markdown supported)"
        aria-label="Comment"
        className="field-sizing-content min-h-20 w-full resize-none bg-transparent p-3 text-base outline-none placeholder:text-fg-subtle"
      />
      {matches.length > 0 && (
        <ul className="absolute bottom-full left-3 mb-1 w-56 rounded-lg bg-elevated p-1 shadow-pop" role="listbox">
          {matches.map((m) => (
            <li key={m.userId}>
              <button
                className="flex h-7 w-full items-center gap-2 rounded px-2 text-sm hover:bg-hover"
                onClick={() => { setBody((b) => b.replace(/@(\w{0,20})$/, `@[${m.displayName}](${m.userId}) `)); setMention(null); }}
              >
                <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} size={16} />{m.displayName}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end p-2">
        <Button size="sm" variant="primary" disabled={!body.trim() || busy} onClick={submit}>Comment</Button>
      </div>
    </div>
  );
}
