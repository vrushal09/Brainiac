import { useCallback, useEffect, useMemo, useState, type HTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router';
import { doc, updateDoc } from '@yg/localdb/client';
import { Check, Columns3, ExternalLink, LayoutDashboard, List, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { PROVIDER_LABEL, statusTransitionPatch, type DashboardIssue, type DashboardWorkspace, type IntegrationProvider, type StatusCategory } from '@yg/domain';
import { api, errorMessage } from '@/lib/api';
import { auth, db } from '@/lib/local';
import { cn, formatDate } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { Picker } from '@/components/ui/Picker';
import { PriorityIcon, StatusIcon } from '@/components/ui/icons';

/** Every workflow, whatever its custom state names, maps onto these shared columns. */
const GROUPS: { category: StatusCategory; label: string }[] = [
  { category: 'started', label: 'In progress' },
  { category: 'unstarted', label: 'Todo' },
  { category: 'backlog', label: 'Backlog' },
  { category: 'completed', label: 'Done' },
  { category: 'canceled', label: 'Canceled' },
];
const CATEGORY_COLOR: Record<StatusCategory, string> = {
  triage: '#F97316', backlog: '#8B8D98', unstarted: '#8B8D98', started: '#EAB308', completed: '#2567B0', canceled: '#8B8D98',
};
type Source = 'all' | 'yg' | IntegrationProvider;
type Row = DashboardIssue & { ws: DashboardWorkspace };
type Layout = 'list' | 'board';
type DashboardProject = DashboardWorkspace['projects'][number];

const PROJECT_COLUMNS: { state: DashboardProject['state']; label: string }[] = [
  { state: 'planned', label: 'Planned' },
  { state: 'active', label: 'In progress' },
  { state: 'paused', label: 'Paused' },
  { state: 'completed', label: 'Completed' },
  { state: 'canceled', label: 'Canceled' },
];
const LAYOUT_KEY = 'yg.everything.layout';
const rowKey = (r: Row) => `${r.ws.id}/${r.id}`;

/** Where an issue sits: ones filed before Triage was removed count as backlog. */
const column = (r: Row): StatusCategory => (r.statusCategory === 'triage' ? 'backlog' : r.statusCategory);

/** A team's states in board order (category, then the team's own position). */
function teamStatuses(row: Row) {
  return row.ws.statuses.filter((s) => s.teamId === row.teamId && (s.category !== 'triage' || s.id === row.statusId))
    .sort((a, b) => GROUPS.findIndex((x) => x.category === a.category) - GROUPS.findIndex((x) => x.category === b.category) || a.position - b.position);
}

export function EverythingPage() {
  const [data, setData] = useState<DashboardWorkspace[] | null>(null);
  const [tab, setTab] = useState<'issues' | 'projects'>('issues');
  const [wsFilter, setWsFilter] = useState<string | null>(null);
  const [source, setSource] = useState<Source>('all');
  const [showClosed, setShowClosed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [layout, setLayoutState] = useState<Layout>(() => (localStorage.getItem(LAYOUT_KEY) === 'board' ? 'board' : 'list'));
  const setLayout = (l: Layout) => { setLayoutState(l); localStorage.setItem(LAYOUT_KEY, l); };

  const fetchData = useCallback(async () => {
    try { setData((await api.myDashboard()).workspaces); setLoadError(null); } catch (e) { setLoadError(errorMessage(e)); toast.error(errorMessage(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void fetchData(); }, [fetchData]);
  const load = () => { setLoading(true); void fetchData(); };

  const workspaces = useMemo(() => (data ?? []).filter((w) => !wsFilter || w.id === wsFilter), [data, wsFilter]);
  const matchSource = useCallback((provider: string | null | undefined) => source === 'all' || (source === 'yg' ? !provider : provider === source), [source]);
  const rows: Row[] = useMemo(() => workspaces.flatMap((w) => w.issues.map((i) => ({ ...i, ws: w })))
    .filter((r) => matchSource(r.external?.provider))
    .sort((a, b) => (a.priority || 5) - (b.priority || 5) || b.updatedAt - a.updatedAt),
  [workspaces, matchSource]);
  const providers = useMemo(() => [...new Set((data ?? []).flatMap((w) => w.teams.map((t) => t.provider)).filter(Boolean))] as IntegrationProvider[], [data]);

  const setStatus = async (row: Row, statusId: string) => {
    const s = row.ws.statuses.find((x) => x.id === statusId);
    if (!s || s.id === row.statusId) return;
    const t = new Date().getTime();
    try {
      await updateDoc(doc(db, `workspaces/${row.ws.id}/issues/${row.id}`), {
        statusId: s.id, ...statusTransitionPatch(row, s.category, t), updatedAt: t, lastActorId: auth.currentUser!.uid, lastVia: 'web',
      });
      setData((cur) => cur && cur.map((w) => w.id !== row.ws.id ? w : { ...w, issues: w.issues.map((i) => i.id === row.id ? { ...i, statusId: s.id, statusCategory: s.category, updatedAt: t } : i) }));
      toast.success(`${row.identifier} → ${s.name}${row.external ? ` (syncing to ${PROVIDER_LABEL[row.external.provider]})` : ''}`);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  /** "Done" maps to the first completed state of that issue's own team workflow. */
  const markDone = (row: Row) => moveToCategory(row, 'completed');
  /** Board drop: the first state of that category in the issue's own team workflow. */
  const moveToCategory = (row: Row, category: StatusCategory) => {
    if (row.statusCategory === category) return;
    const target = row.ws.statuses.filter((s) => s.teamId === row.teamId && s.category === category).sort((a, b) => a.position - b.position)[0];
    const label = GROUPS.find((g) => g.category === category)?.label ?? category;
    if (target) void setStatus(row, target.id); else toast.error(`That team's workflow has no ${label} state`);
  };

  if (!data && loadError) {
    return <EmptyState className="h-full" icon={<LayoutDashboard size={24} />} title="Couldn’t load your workspaces" body={loadError}
      action={<Button onClick={load} disabled={loading}><RefreshCw size={13} className={cn(loading && 'animate-spin')} />Try again</Button>} />;
  }
  if (!data) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  const chip = (active: boolean) => cn('rounded-full border px-2.5 py-0.5 text-sm', active ? 'border-accent bg-accent-soft text-fg' : 'border-border text-fg-muted hover:text-fg');
  const groups = GROUPS.filter((g) => showClosed || (g.category !== 'completed' && g.category !== 'canceled'));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4">
        <LayoutDashboard size={16} />
        <h1 className="font-semibold">All workspaces</h1>
        <div className="ml-2 flex rounded-md border border-border p-0.5" role="tablist" aria-label="Show">
          {(['issues', 'projects'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('rounded px-2.5 py-0.5 text-sm', tab === t ? 'bg-active text-fg' : 'text-fg-muted hover:text-fg')}>{t === 'issues' ? 'My issues' : 'Projects'}</button>)}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" onClick={load} disabled={loading} aria-label="Refresh"><RefreshCw size={13} className={cn(loading && 'animate-spin')} />Refresh</Button>
          <div className="flex rounded-md border border-border p-0.5" role="radiogroup" aria-label="Layout">
            {([['list', List], ['board', Columns3]] as const).map(([l, Icon]) => (
              <button key={l} role="radio" aria-checked={layout === l} aria-label={`${l} layout`} title={l === 'list' ? 'List' : 'Board (columns)'} onClick={() => setLayout(l)}
                className={cn('rounded px-1.5 py-0.5', layout === l ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover')}>
                <Icon size={14} />
              </button>
            ))}
          </div>
        </div>
      </header>
      <div className={cn('flex min-h-0 flex-1 flex-col', layout === 'list' ? 'overflow-y-auto' : 'overflow-hidden')}>
      <div className={cn('flex min-h-0 flex-1 flex-col py-4', layout === 'list' ? 'mx-auto w-full max-w-5xl px-6' : 'px-4')}>
        <div className="mb-5 flex flex-wrap items-center gap-1.5">
          <button className={chip(!wsFilter)} onClick={() => setWsFilter(null)}>All ({data.length})</button>
          {data.map((w) => <button key={w.id} className={chip(wsFilter === w.id)} onClick={() => setWsFilter(w.id)}>{w.name}{w.kind === 'personal' && ' · personal'}</button>)}
          {providers.length > 0 && <span className="mx-1 h-4 border-l border-border" />}
          {providers.length > 0 && (['all', 'yg', ...providers] as Source[]).map((s) => (
            <button key={s} className={chip(source === s)} onClick={() => setSource(s)}>{s === 'all' ? 'Any source' : s === 'yg' ? 'vBot' : PROVIDER_LABEL[s]}</button>
          ))}
          {tab === 'issues' && <label className="ml-auto flex items-center gap-2 text-sm text-fg-muted"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} className="accent-[var(--yg-accent)]" />Show done</label>}
        </div>
        {data.filter((w) => w.error).map((w) => <p key={w.id} className="mb-2 text-sm text-danger">{w.name}: {w.error}</p>)}

        {tab === 'issues' ? (
          rows.length === 0 ? <EmptyState title="Nothing assigned to you" body="Issues assigned to you in any workspace, including Linear and Plane teams synced into vBot, show up here." />
          : layout === 'board' ? <IssueBoardView rows={rows} groups={groups} onStatus={setStatus} onMove={moveToCategory} />
          : groups.map((g) => {
            const list = rows.filter((r) => column(r) === g.category);
            if (!list.length) return null;
            return (
              <section key={g.category} className="mb-6">
                <h2 className="mb-1 flex items-center gap-2 text-sm font-medium"><StatusIcon category={g.category} color={CATEGORY_COLOR[g.category]} />{g.label}<span className="text-fg-subtle">{list.length}</span></h2>
                <div className="divide-y divide-border rounded-lg border border-border bg-elevated">
                  {list.map((r) => {
                    const team = r.ws.teams.find((t) => t.id === r.teamId);
                    const statuses = teamStatuses(r);
                    const status = statuses.find((s) => s.id === r.statusId);
                    return (
                      <div key={`${r.ws.id}/${r.id}`} className="flex items-center gap-2 px-3 py-2 text-sm">
                        <PriorityIcon priority={r.priority} />
                        <Picker
                          value={r.statusId}
                          onChange={(id) => void setStatus(r, id)}
                          placeholder="Change status…"
                          options={statuses.map((s) => ({ value: s.id, label: s.name, icon: <StatusIcon category={s.category} color={s.color} /> }))}
                          trigger={<button aria-label={`Status: ${status?.name ?? 'unknown'}`} className="rounded p-0.5 hover:bg-hover"><StatusIcon category={r.statusCategory} color={status?.color ?? CATEGORY_COLOR[r.statusCategory]} /></button>}
                        />
                        <span className="w-20 shrink-0 font-mono text-xs text-fg-muted">{r.identifier}</span>
                        <Link to={`/${r.ws.id}/issue/${r.identifier}`} className="min-w-0 flex-1 truncate hover:underline">{r.title}</Link>
                        {r.external && (r.external.url
                          ? <a href={r.external.url} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-1 rounded border border-border px-1.5 text-xs text-fg-muted hover:text-fg">{PROVIDER_LABEL[r.external.provider]} {r.external.identifier}<ExternalLink size={10} /></a>
                          : <span className="shrink-0 rounded border border-border px-1.5 text-xs text-fg-muted">{PROVIDER_LABEL[r.external.provider]}</span>)}
                        {r.dueDate && <span className="shrink-0 text-xs text-fg-subtle">{formatDate(r.dueDate)}</span>}
                        <span className="hidden w-36 shrink-0 truncate text-right text-xs text-fg-subtle sm:block">{r.ws.name}{team && r.ws.teams.length > 1 && ` · ${team.key}`}</span>
                        {g.category !== 'completed' && g.category !== 'canceled' && (
                          <button onClick={() => markDone(r)} aria-label={`Mark ${r.identifier} done`} title="Mark done" className="rounded p-1 text-fg-subtle hover:bg-hover hover:text-fg"><Check size={14} /></button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })
        ) : (
          workspaces.every((w) => !w.projects.some((p) => matchSource(p.provider))) ? <EmptyState title="No projects" body="Projects from every workspace you belong to, including Linear projects synced into vBot, show up here." />
          : layout === 'board' ? <ProjectBoardView projects={workspaces.flatMap((w) => w.projects.filter((p) => matchSource(p.provider)).map((p) => ({ p, w })))} />
          : workspaces.map((w) => {
            const projects = w.projects.filter((p) => matchSource(p.provider));
            if (!projects.length) return null;
            return (
              <section key={w.id} className="mb-6">
                <h2 className="mb-1 text-sm font-medium">{w.name} <span className="text-fg-subtle">{projects.length}</span></h2>
                <div className="divide-y divide-border rounded-lg border border-border bg-elevated">
                  {projects.map((p) => {
                    const pct = p.issueCount ? Math.round((p.completedIssueCount / p.issueCount) * 100) : 0;
                    return (
                      <Link key={p.id} to={`/${w.id}/project/${p.id}`} className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-hover">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: p.color }} />
                        <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                        {p.provider && <span className="rounded border border-border px-1.5 text-xs text-fg-muted">{PROVIDER_LABEL[p.provider as IntegrationProvider] ?? p.provider}</span>}
                        <span className="w-24 shrink-0 text-xs capitalize text-fg-muted">{p.state.replace('_', ' ')}</span>
                        <span className="flex w-32 shrink-0 items-center gap-2">
                          <span className="h-1.5 flex-1 overflow-hidden rounded bg-hover"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
                          <span className="w-8 text-right text-xs text-fg-subtle">{pct}%</span>
                        </span>
                        <span className="w-20 shrink-0 text-right text-xs text-fg-subtle">{p.targetDate ? formatDate(p.targetDate) : ''}</span>
                      </Link>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
      </div>
    </div>
  );
}

function Column({ title, icon, count, children, over, ...drop }: {
  title: string; icon: ReactNode; count: number; children: ReactNode; over?: boolean;
} & Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>) {
  return (
    <section aria-label={title} {...drop}
      className={cn('flex h-full w-72 shrink-0 flex-col rounded-lg bg-bg-subtle transition-colors', over && 'bg-accent-soft ring-1 ring-accent/50')}>
      <h2 className="flex h-9 shrink-0 items-center gap-2 px-3 text-sm font-medium">{icon}{title}<span className="text-fg-subtle tabular-nums">{count}</span></h2>
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-1.5 pb-2">{children}</div>
    </section>
  );
}

/** "My issues" as columns by state category. Drag a card to another column to move it to that state in its own team's workflow. */
function IssueBoardView({ rows, groups, onStatus, onMove }: {
  rows: Row[]; groups: typeof GROUPS; onStatus: (r: Row, statusId: string) => Promise<void>; onMove: (r: Row, c: StatusCategory) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<StatusCategory | null>(null);
  const byKey = useMemo(() => new Map(rows.map((r) => [rowKey(r), r])), [rows]);
  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2" aria-label="Board">
      {groups.map((g) => {
        const list = rows.filter((r) => column(r) === g.category);
        return (
          <Column
            key={g.category} title={g.label} count={list.length} over={over === g.category}
            icon={<StatusIcon category={g.category} color={CATEGORY_COLOR[g.category]} />}
            onDragOver={(e) => { if (!dragging) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(g.category); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === g.category ? null : o)); }}
            onDrop={(e) => {
              e.preventDefault();
              const row = byKey.get(e.dataTransfer.getData('text/plain'));
              setOver(null); setDragging(null);
              if (row) onMove(row, g.category);
            }}
          >
            {list.length === 0 && <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-fg-subtle">{dragging ? 'Drop here' : 'No issues'}</p>}
            {list.map((r) => {
              const statuses = teamStatuses(r);
              const status = statuses.find((s) => s.id === r.statusId);
              const team = r.ws.teams.find((t) => t.id === r.teamId);
              const closed = r.statusCategory === 'completed' || r.statusCategory === 'canceled';
              return (
                <article
                  key={rowKey(r)} draggable
                  onDragStart={(e) => { e.dataTransfer.setData('text/plain', rowKey(r)); e.dataTransfer.effectAllowed = 'move'; setDragging(rowKey(r)); }}
                  onDragEnd={() => { setDragging(null); setOver(null); }}
                  className={cn('group cursor-grab rounded-md border border-border bg-elevated p-2.5 text-sm shadow-[0_1px_1px_rgb(0_0_0/0.04)] transition hover:border-border-strong active:cursor-grabbing', dragging === rowKey(r) && 'opacity-40')}
                >
                  <div className="mb-1 flex items-center gap-1.5 text-xs text-fg-subtle">
                    <span className="font-mono">{r.identifier}</span>
                    <span className="min-w-0 flex-1 truncate text-right">{r.ws.name}{team && r.ws.teams.length > 1 && ` · ${team.key}`}</span>
                  </div>
                  <Link to={`/${r.ws.id}/issue/${r.identifier}`} draggable={false} className={cn('line-clamp-2 font-medium hover:underline', closed && 'text-fg-muted')}>{r.title}</Link>
                  <div className="mt-2 flex items-center gap-1.5">
                    <Picker
                      value={r.statusId}
                      onChange={(id) => void onStatus(r, id)}
                      placeholder="Change status…"
                      options={statuses.map((s) => ({ value: s.id, label: s.name, icon: <StatusIcon category={s.category} color={s.color} /> }))}
                      trigger={<button aria-label={`Status: ${status?.name ?? 'unknown'}`} className="flex items-center gap-1 rounded px-1 py-0.5 text-xs text-fg-muted hover:bg-hover hover:text-fg"><StatusIcon category={r.statusCategory} color={status?.color ?? CATEGORY_COLOR[r.statusCategory]} />{status?.name}</button>}
                    />
                    <PriorityIcon priority={r.priority} />
                    {r.external && <span className="rounded border border-border px-1 text-[10.5px] text-fg-muted">{PROVIDER_LABEL[r.external.provider]}</span>}
                    {r.dueDate && <span className="text-xs text-fg-subtle">{formatDate(r.dueDate)}</span>}
                    {!closed && (
                      <button onClick={() => onMove(r, 'completed')} aria-label={`Mark ${r.identifier} done`} title="Mark done"
                        className="ml-auto rounded p-0.5 text-fg-subtle opacity-0 transition hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"><Check size={13} /></button>
                    )}
                  </div>
                </article>
              );
            })}
          </Column>
        );
      })}
    </div>
  );
}

/** Projects from every workspace as columns by project state (read-only; open a project to change it). */
function ProjectBoardView({ projects }: { projects: { p: DashboardProject; w: DashboardWorkspace }[] }) {
  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2" aria-label="Board">
      {PROJECT_COLUMNS.map((c) => {
        const list = projects.filter(({ p }) => p.state === c.state);
        return (
          <Column key={c.state} title={c.label} count={list.length} icon={<span className="h-2 w-2 rounded-full bg-fg-subtle" />}>
            {list.length === 0 && <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-fg-subtle">No projects</p>}
            {list.map(({ p, w }) => {
              const pct = p.issueCount ? Math.round((p.completedIssueCount / p.issueCount) * 100) : 0;
              return (
                <Link key={`${w.id}/${p.id}`} to={`/${w.id}/project/${p.id}`} className="block rounded-md border border-border bg-elevated p-2.5 text-sm transition hover:border-border-strong">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: p.color }} />
                    <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                    {p.provider && <span className="rounded border border-border px-1 text-[10.5px] text-fg-muted">{PROVIDER_LABEL[p.provider as IntegrationProvider] ?? p.provider}</span>}
                  </div>
                  <div className="mt-1 truncate text-xs text-fg-subtle">{w.name}{p.targetDate && ` · due ${formatDate(p.targetDate)}`}</div>
                  <div className="mt-2 flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded bg-hover"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
                    <span className="w-8 text-right text-xs tabular-nums text-fg-subtle">{pct}%</span>
                  </div>
                </Link>
              );
            })}
          </Column>
        );
      })}
    </div>
  );
}
