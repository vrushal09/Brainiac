import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { collection, limit, query, where } from '@yg/localdb/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Archive, ArchiveRestore, ChevronLeft, ExternalLink, Link2, Plus, SquareTerminal } from 'lucide-react';
import { toast } from 'sonner';
import { parseIdentifier, PRIORITY_LABEL, PROVIDER_LABEL, type ExternalRef, type Issue } from '@yg/domain';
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

export function IssuePage() {
  const { identifier } = useParams();
  const ws = useWorkspace();
  const navigate = useNavigate();
  const { issue, loading } = useIssueByIdentifier(identifier);
  useShortcut('Escape', () => navigate(-1));

  if (loading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (!issue) {
    return <EmptyState title="Issue not found" body="It may have been deleted, moved, or you may not have access to it." action={<Button onClick={() => navigate(`/${ws.workspace.id}`)}>Go to my issues</Button>} />;
  }
  return <IssueDetail issue={issue} />;
}

function IssueDetail({ issue }: { issue: Issue }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const provider = useProviders((s) => s.data?.selected);
  const loadProviders = useProviders((s) => s.load);
  useEffect(() => { void loadProviders(); }, [loadProviders]);
  const patch = usePatchIssue();
  const team = ws.teamById.get(issue.teamId);
  const parent = useIssueById(issue.parentId);
  const canEdit = ws.can('issues.update');
  const [picker, setPicker] = useState<null | 'status' | 'priority' | 'assignee' | 'label' | 'project'>(null);
  useShortcut('s', () => canEdit && setPicker('status'));
  useShortcut('p', () => canEdit && setPicker('priority'));
  useShortcut('a', () => canEdit && setPicker('assignee'));
  useShortcut('l', () => canEdit && setPicker('label'));
  const ctl = (k: NonNullable<typeof picker>) => ({ open: picker === k ? true : undefined, onOpenChange: (o: boolean) => setPicker(o ? k : null) });

  const copyLink = async () => {
    await navigator.clipboard.writeText(`${webOrigin()}/${ws.workspace.id}/issue/${issue.identifier}`);
    toast.success('Link copied');
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RecordRecent kind="issue" targetId={issue.id} label={`${issue.identifier} ${issue.title}`} />
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-sm">
        <button onClick={() => navigate(-1)} className="rounded p-1 text-fg-subtle hover:bg-hover" aria-label="Back"><ChevronLeft size={16} /></button>
        <Link to={`/${ws.workspace.id}/team/${team?.id}`} className="text-fg-muted hover:text-fg">{team?.name}</Link>
        <span className="text-fg-subtle">›</span>
        {parent && (
          <>
            <Link to={`/${ws.workspace.id}/issue/${parent.identifier}`} className="truncate text-fg-muted hover:text-fg">{parent.identifier}</Link>
            <span className="text-fg-subtle">›</span>
          </>
        )}
        <span className="font-mono">{issue.identifier}</span>
        {issue.external && <ExternalBadge external={issue.external} />}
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
      {issue.archivedAt && <div className="border-b border-border bg-warning/10 px-4 py-1.5 text-sm text-warning">This issue is archived.</div>}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <main className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-6 py-6">
            <EditableTitle issue={issue} disabled={!canEdit} />
            <EditableDescription issue={issue} disabled={!canEdit} />
            <IssueAgentPanel issue={issue} canEdit={canEdit} />
            <Attachments issue={issue} canEdit={canEdit} />
            <IssueLinks issue={issue} />
            <SubIssues issue={issue} />
            <ActivityFeed issue={issue} />
          </div>
        </main>
        <aside className="w-full shrink-0 border-t border-border bg-panel p-4 lg:w-72 lg:border-t-0 lg:border-l" aria-label="Properties">
          <dl className={cn('grid grid-cols-[88px_1fr] items-center gap-y-1.5 text-sm', !canEdit && 'pointer-events-none opacity-80')}>
            <dt className="text-fg-subtle">Status</dt>
            <dd>
              <StatusPicker issue={issue} {...ctl('status')} trigger={<StatusChip issue={issue} />} />
            </dd>
            <dt className="text-fg-subtle">Priority</dt>
            <dd><PriorityPicker issue={issue} withLabel {...ctl('priority')} /></dd>
            <dt className="text-fg-subtle">Assignees</dt>
            <dd><AssigneePicker issue={issue} withLabel {...ctl('assignee')} /></dd>
            <dt className="text-fg-subtle">Labels</dt>
            <dd><LabelPicker issue={issue} {...ctl('label')} /></dd>
            <dt className="text-fg-subtle">Due date</dt>
            <dd><DueDatePicker issue={issue} withLabel /></dd>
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
          <div className="mt-4 space-y-1 border-t border-border pt-3 text-xs text-fg-subtle">
            <p>Created {timeAgo(issue.createdAt)} by {ws.memberById.get(issue.creatorId)?.displayName ?? 'someone'}</p>
            <p>Updated {timeAgo(issue.updatedAt)}</p>
            <p className="pt-1">{PRIORITY_LABEL[issue.priority]} · {issue.type}</p>
          </div>
        </aside>
      </div>
    </div>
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
  cycleId: 'cycle', dueDate: 'due date', title: 'title', description: 'description', estimate: 'estimate', parentId: 'parent',
};

function ActivityFeed({ issue }: { issue: Issue }) {
  const files = useImportedFiles(useWorkspace().workspace.id, issue.id);
  const ws = useWorkspace();
  const comments = useComments(ws.workspace.id, issue.id);
  const activity = useActivity(ws.workspace.id, issue.id);
  const items = useMemo(() => {
    const a = activity.data.filter((x) => x.kind !== 'commented').map((x) => ({ t: x.createdAt, k: 'a' as const, x }));
    const c = comments.data.filter((x) => !x.deletedAt).map((x) => ({ t: x.createdAt, k: 'c' as const, x }));
    return [...a, ...c].sort((p, q) => p.t - q.t);
  }, [activity.data, comments.data]);
  const describe = (field: string | null, to: unknown) => {
    if (field === 'statusId') return <>changed status to <b className="font-medium text-fg">{ws.statusById.get(String(to))?.name ?? '—'}</b></>;
    if (field === 'priority') return <>set priority to <b className="font-medium text-fg">{PRIORITY_LABEL[(to as 0) ?? 0]}</b></>;
    if (field === 'assigneeIds') return <>set assignees to <b className="font-medium text-fg">{(to as string[]).map((u) => ws.memberById.get(u)?.displayName ?? 'someone').join(', ') || 'none'}</b></>;
    if (field === 'projectId') return <>moved to project <b className="font-medium text-fg">{to ? ws.projectById.get(String(to))?.name ?? 'a project' : 'none'}</b></>;
    return <>updated {FIELD_LABEL[field ?? ''] ?? field}</>;
  };
  return (
    <section className="mt-10 border-t border-border pt-6" aria-label="Activity">
      <h2 className="mb-3 text-sm font-medium text-fg-muted">Activity</h2>
      <ol className="space-y-3">
        {items.map((it) => {
          if (it.k === 'a') {
            const a = it.x;
            const who = ws.memberById.get(a.actorId);
            return (
              <li key={`a${a.id}`} className="flex items-center gap-2 pl-1 text-sm text-fg-muted">
                <Avatar id={a.actorId} name={who?.displayName ?? '?'} photoURL={who?.photoURL} size={16} />
                <span><b className="font-medium text-fg">{who?.displayName ?? (a.via === 'automation' || a.via === 'agent' ? (a as { actorName?: string }).actorName ?? (a.via === 'agent' ? 'vBot Agent' : 'Automation') : a.via === 'integration' ? providerName(a.actorId) : 'Someone')}</b>{' '}
                  {a.kind === 'created' ? 'created the issue' : a.kind === 'archived' ? 'archived the issue' : a.kind === 'restored' ? 'restored the issue' : describe(a.field, a.to)}
                  {a.via !== 'web' && a.via !== 'system' && <span className="ml-1 rounded bg-hover px-1 text-xs">via {a.via === 'integration' ? providerName(issue.external?.provider ?? a.actorId) : a.via}</span>}
                </span>
                <span className="text-fg-subtle">· {timeAgo(a.createdAt)}</span>
              </li>
            );
          }
          const c = it.x;
          const who = ws.memberById.get(c.authorId);
          const automated = (c as { via?: string }).via === 'automation';
          const agent = (c as { via?: string }).via === 'agent';
          const synced = c.external ? providerName(c.external.provider) : null;
          return (
            <li key={`c${c.id}`} className="rounded-lg border border-border bg-elevated p-3">
              <div className="mb-1 flex items-center gap-2 text-sm">
                <Avatar id={c.authorId} name={who?.displayName ?? '?'} photoURL={who?.photoURL} size={18} />
                <span className="font-medium">{who?.displayName ?? c.authorName ?? (automated ? 'vBot Automation' : 'Former member')}</span>
                {automated && <span className="rounded bg-hover px-1 text-xs text-fg-muted">automation</span>}
                {agent && <span className="rounded bg-hover px-1 text-xs text-fg-muted">agent</span>}
                {synced && <span className="rounded bg-hover px-1 text-xs text-fg-muted" title={`Synced with ${synced}`}>{synced}</span>}
                <span className="text-fg-subtle">{timeAgo(c.createdAt)}{c.editedAt ? ' · edited' : ''}</span>
              </div>
              <div className="prose-yg"><Markdown remarkPlugins={[remarkGfm]} components={{ img: (p) => <MarkdownImage src={typeof p.src === 'string' ? p.src : undefined} alt={p.alt} wsId={ws.workspace.id} issueId={issue.id} files={files} /> }}>{c.body.replace(/@\[([^\]]+)\]\([^)]+\)/g, '**@$1**')}</Markdown></div>
            </li>
          );
        })}
      </ol>
      {ws.can('comments.create') && <CommentBox issue={issue} />}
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
    <div className="relative mt-4 rounded-lg border border-border bg-elevated focus-within:border-accent">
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


const providerName = (p: string) => PROVIDER_LABEL[p as keyof typeof PROVIDER_LABEL] ?? 'Integration';

/** The synced Linear/Plane item. URLs are server-written; only https links are rendered. */
/** Links imported from Linear/Plane (pull requests, docs, …), server-written. */
function IssueLinks({ issue }: { issue: Issue }) {
  const ws = useWorkspace();
  const { data } = useLiveQuery<{ id: string; url: string; title: string; source: string }>(
    query(collection(db, `workspaces/${ws.workspace.id}/issues/${issue.id}/links`), limit(50)),
    (id, d) => ({ ...(d as { url: string; title: string; source: string }), id }), [ws.workspace.id, issue.id],
  );
  if (!data.length) return null;
  return (
    <section aria-label="Links" className="mt-6">
      <h2 className="mb-2 text-sm font-medium text-fg-muted">Links · {data.length}</h2>
      <ul className="space-y-1">
        {data.map((l) => (
          <li key={l.id}>
            <a href={l.url} target="_blank" rel="noreferrer noopener" className="flex items-center gap-2 rounded-md border border-border bg-elevated px-3 py-1.5 text-sm hover:border-border-strong">
              <Link2 size={13} className="shrink-0 text-fg-subtle" /><span className="min-w-0 flex-1 truncate">{l.title}</span>
              <span className="shrink-0 text-xs text-fg-subtle">{PROVIDER_LABEL[l.source as ExternalRef['provider']] ?? l.source}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ExternalBadge({ external }: { external: ExternalRef }) {
  const label = `${providerName(external.provider)}${external.identifier ? ` ${external.identifier}` : ''}`;
  const safe = external.url && /^https:\/\//i.test(external.url) ? external.url : null;
  const cls = 'inline-flex items-center gap-1 rounded bg-hover px-1.5 py-0.5 text-xs text-fg-muted';
  return safe ? (
    <a href={safe} target="_blank" rel="noopener noreferrer" className={cn(cls, 'hover:text-fg')} title={`Open in ${providerName(external.provider)} (changes sync both ways)`}>
      {label}<ExternalLink size={11} aria-hidden />
    </a>
  ) : <span className={cls} title="Syncing">{label}</span>;
}
