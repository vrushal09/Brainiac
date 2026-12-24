import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CalendarDays, CircleCheck, Eye, Flag, Folder, LoaderCircle, MonitorSmartphone, Search, SlidersHorizontal, Tag, TriangleAlert, Users, Workflow } from 'lucide-react';
import { PRIORITY_LABEL, projectRepo, type Automation } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { useAgentRepos, useWorkspaceRuns } from '@/data/agents';
import { useWorkspaceIssues } from '@/data/issues';
import { desktop } from '@/lib/desktop';
import { restJson } from '@/lib/rest';
import { cn, timeAgo } from '@/lib/utils';
import { EmptyState, inputCls, ListSkeleton } from '@/components/ui/misc';
import { RunStatusBadge } from '@/components/agents/AgentBits';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { RunChat } from '@/components/agents/RunChat';
import { IssueAgentPanel } from '@/components/agents/IssueAgentPanel';
import { Approvals } from '@/components/agents/Approvals';
import { AutomationRules } from './SettingsAutomations';
import { workItems, type WorkTab } from './work-items';
import { seenKey, useSeen } from '@/data/seen';
import { Avatar } from '@/components/ui/Avatar';

const TABS = [
  { id: 'active', label: 'In progress', icon: LoaderCircle, empty: 'Nothing running', hint: 'Move a task to In progress.' },
  { id: 'blocked', label: 'Blocked', icon: TriangleAlert, empty: 'Nothing blocked', hint: 'Questions from agents and blocked tasks show here.' },
  { id: 'review', label: 'Review', icon: Eye, empty: 'Nothing to review', hint: 'Finished work waits here.' },
  { id: 'done', label: 'Finished', icon: CircleCheck, empty: 'Nothing finished', hint: 'Merged tasks land here.' },
] satisfies { id: WorkTab; label: string; icon: typeof Eye; empty: string; hint: string }[];

/** A select or input with its icon inside. */
function Filter({ icon: Icon, children }: { icon: typeof Eye; children: React.ReactNode }) {
  return (
    <div className="relative min-w-0 flex-1 [&>input]:pl-7 [&>select]:pl-7">
      <Icon size={13} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-fg-subtle" aria-hidden />
      {children}
    </div>
  );
}

/**
 * Automations: the work going on now, by people and by their agents, with a chat for each agent run.
 * Under a project it shows that project only. Rules made earlier stay editable under "Rules".
 */
export function AutomationsPage() {
  const ws = useWorkspace();
  const { project, base } = useProjectScope();
  const runs = useWorkspaceRuns(ws);
  const issues = useWorkspaceIssues(ws);
  const [params, setParams] = useSearchParams();
  const [hasRules, setHasRules] = useState(false);
  const canManage = ws.can('automations.manage');
  useEffect(() => {
    if (!canManage) return;
    restJson<Automation[]>(`/workspaces/${ws.workspace.id}/automations`).then((r) => setHasRules(r.length > 0)).catch(() => setHasRules(false));
  }, [canManage, ws.workspace.id]);

  const tab = (params.get('tab') ?? 'active') as WorkTab | 'rules';
  const person = params.get('user') ?? '';
  const priority = params.get('priority') ?? '';
  const labelId = params.get('tag') ?? '';
  const days = Number(params.get('days') ?? 0) || 0;
  const only = project?.id ?? params.get('project') ?? '';
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const repos = useAgentRepos(ws);
  const set = (key: string, value: string) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'run') next.delete('run');
    if (key !== 'task') next.delete('task');
    return next;
  }, { replace: true });

  const viewer = useMemo(() => ({ userId: ws.me.userId, admin: ws.isAdmin }), [ws.me.userId, ws.isAdmin]);
  const reviewStatusIds = useMemo(() => new Set([...ws.statusById.values()].filter((s) => /review/i.test(s.name)).map((s) => s.id)), [ws.statusById]);
  const all = useMemo(() => workItems(runs.data, issues.data, {
    teamId: only || undefined, userId: person || undefined, viewer, reviewStatusIds,
    priority: priority ? Number(priority) : undefined, labelId: labelId || undefined,
    since: days > 0 ? Date.now() - days * 86_400_000 : undefined,
  }), [runs.data, issues.data, only, person, viewer, priority, labelId, days, reviewStatusIds]);
  // Opening a tab is seeing what is in it, so its number goes.
  const seen = useSeen((s) => s.keys);
  useEffect(() => { if (tab !== 'rules') useSeen.getState().mark(all[tab]); }, [all, tab]);
  const unseen = (id: WorkTab) => (id === 'done' || id === tab ? 0 : all[id].filter((i) => !seen.has(seenKey(i))).length);
  const words = search.trim().toLowerCase();
  const list = tab === 'rules' ? [] : all[tab].filter((i) => !words || `${i.identifier} ${i.title}`.toLowerCase().includes(words));
  // Only a run in the list can be opened: someone not on the task cannot reach it through a link either.
  // A row without a run opens its chat pane too, where the agent is started; never the task's details.
  const taskId = params.get('task');
  const picked = list.find((i) => (taskId ? i.key === taskId || i.run?.issueId === taskId : i.run?.id === params.get('run')))
    ?? list.find((i) => i.run) ?? list[0];
  const selected = picked?.run;
  const issueById = useMemo(() => new Map(issues.data.map((i) => [i.id, i])), [issues.data]);
  const unstarted = picked && !picked.run ? issueById.get(picked.key) : undefined;
  const teamById = useMemo(() => new Map(ws.teams.map((t) => [t.id, t])), [ws.teams]);
  const name = (uid: string) => (uid === ws.me.userId ? 'You' : ws.memberById.get(uid)?.displayName ?? 'Someone');
  const chip = (active: boolean) => cn('inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm', active ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover');
  const activeFilters = [person, priority, labelId, days ? 'days' : '', project ? '' : only].filter(Boolean).length;
  const open = showFilters || activeFilters > 0;
  const current = TABS.find((t) => t.id === tab) ?? TABS[0]!;
  // What stops an agent from starting, said before someone finds out the hard way.
  const unset = (project ? [project] : ws.teams).filter((t) => !t.archivedAt && !projectRepo(repos.data, t.id));
  const warnings = [
    !desktop && { icon: MonitorSmartphone, text: 'Agents start from the Brainiac desktop app.', to: null },
    !repos.loading && unset.length > 0 && ws.can('agents.run') && { icon: TriangleAlert, text: unset.length === 1 ? `${unset[0]!.name} has no code set up` : `${unset.length} projects have no code set up`, to: `/${ws.workspace.id}/team/${unset[0]!.id}/settings` },
  ].filter((w) => !!w);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <Workflow size={15} className="text-fg-muted" /><h1 className="mr-2 text-sm font-medium">Automations</h1>
        <div data-tour="work-tabs" className="mr-auto flex flex-wrap gap-1" role="group" aria-label="Show">
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-pressed={tab === t.id} aria-label={t.label} title={t.label} className={chip(tab === t.id)} onClick={() => set('tab', t.id)}>
              <t.icon size={14} />{tab === t.id && t.label}
              {unseen(t.id) > 0 && <span className="min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-accent-fg">{unseen(t.id)}</span>}
            </button>
          ))}
          {hasRules && <button type="button" aria-pressed={tab === 'rules'} aria-label="Rules" title="Rules" className={chip(tab === 'rules')} onClick={() => set('tab', 'rules')}><SlidersHorizontal size={14} />{tab === 'rules' && 'Rules'}</button>}
        </div>
      </header>

      {tab === 'rules' ? (
        <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-3xl px-8 py-6"><AutomationRules /></div></div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border md:max-h-none md:w-80 md:border-r md:border-b-0">
            <div className="space-y-2 border-b border-border p-2">
              <div className="flex gap-1.5">
                <Filter icon={Search}><input aria-label="Search tasks" placeholder="Search" className={cn(inputCls, 'h-7 text-sm')} value={search} onChange={(e) => setSearch(e.target.value)} /></Filter>
                <button type="button" aria-label="Filters" title="Filters" aria-expanded={open} onClick={() => setShowFilters((v) => !v)}
                  className={cn('relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border hover:bg-hover', open && 'bg-active')}>
                  <SlidersHorizontal size={13} />
                  {activeFilters > 0 && <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-accent" aria-hidden />}
                </button>
              </div>
              {open && <><div className="flex gap-2">
                <Filter icon={Users}>
                  <select aria-label="Person" className={cn(inputCls, 'h-7 text-sm')} value={person} onChange={(e) => set('user', e.target.value)}>
                    <option value="">Everyone</option>
                    <option value={ws.me.userId}>Only me</option>
                    {ws.members.filter((m) => m.userId !== ws.me.userId).map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
                  </select>
                </Filter>
                {!project && (
                  <Filter icon={Folder}>
                    <select aria-label="Project" className={cn(inputCls, 'h-7 text-sm')} value={only} onChange={(e) => set('project', e.target.value)}>
                      <option value="">All projects</option>
                      {ws.teams.filter((t) => !t.archivedAt).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </Filter>
                )}
              </div>
              <div className="flex gap-2">
                <Filter icon={Flag}>
                  <select aria-label="Priority" className={cn(inputCls, 'h-7 text-sm')} value={priority} onChange={(e) => set('priority', e.target.value)}>
                    <option value="">Any priority</option>
                    {Object.entries(PRIORITY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Filter>
                <Filter icon={Tag}>
                  <select aria-label="Tag" className={cn(inputCls, 'h-7 text-sm')} value={labelId} onChange={(e) => set('tag', e.target.value)}>
                    <option value="">Any tag</option>
                    {ws.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </Filter>
              </div>
              <Filter icon={CalendarDays}>
                <select aria-label="Date" className={cn(inputCls, 'h-7 text-sm')} value={days || ''} onChange={(e) => set('days', e.target.value)}>
                  <option value="">Any time</option>
                  <option value="1">Last 24 hours</option>
                  <option value="7">Last 7 days</option>
                  <option value="30">Last 30 days</option>
                  <option value="90">Last 90 days</option>
                </select>
              </Filter></>}
            </div>
            {warnings.map((w) => (
              <div key={w.text} className="flex items-center gap-2 border-b border-border bg-warning/10 px-3 py-2 text-xs text-warning">
                <w.icon size={13} className="shrink-0" /><span className="min-w-0 flex-1">{w.text}</span>
                {w.to && <Link to={w.to} className="font-medium underline">Set up</Link>}
              </div>
            ))}
            <div className="p-2 empty:hidden"><Approvals /></div>
            {runs.loading || issues.loading ? <div className="p-3"><ListSkeleton rows={4} /></div> : !list.length ? (
              <EmptyState className="py-10" icon={<current.icon size={20} />} title={current.empty} body={current.hint} />
            ) : (
              <ul className="divide-y divide-border">
                {list.map((item) => {
                  const team = teamById.get(item.teamId);
                  const body = (
                    <>
                      <span className="flex items-center gap-2">
                        {team && <span title={team.name} className="flex shrink-0"><ProjectIcon project={team} size={14} /><span className="sr-only">{team.name}</span></span>}
                        <span className="font-mono text-xs text-fg-subtle">{item.identifier}</span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
                      </span>
                      <span className="mt-1 flex items-center gap-2 text-xs text-fg-muted">
                        {item.run?.waiting ? <span className="inline-flex h-5 items-center rounded bg-warning/15 px-1.5 text-warning" title="Needs answer"><TriangleAlert size={12} aria-hidden /><span className="sr-only">Needs answer</span></span>
                          : item.run ? <RunStatusBadge status={item.run.status} /> : <span title="No Brainiac run"><BrainiacAgentIcon size={13} className="text-fg-subtle" aria-label="No Brainiac run" /></span>}
                        <span className="flex shrink-0 -space-x-1">
                          {item.userIds.slice(0, 3).map((id) => <Avatar key={id} id={id} name={ws.memberById.get(id)?.displayName ?? 'Someone'} photoURL={ws.memberById.get(id)?.photoURL} size={16} />)}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{item.userIds.map(name).join(', ') || 'Unassigned'}</span>
                        <span className="shrink-0 text-fg-subtle">{timeAgo(item.at)}</span>
                      </span>
                    </>
                  );
                  const cls = cn('block w-full px-3 py-2.5 text-left hover:bg-hover', item.key === picked?.key && 'bg-active');
                  return (
                    <li key={item.key}>
                      <button type="button" className={cls} aria-current={item.key === picked?.key} onClick={() => (item.run ? set('run', item.run.id) : set('task', item.key))}>{body}</button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="min-h-0 min-w-0 flex-1">
            {selected ? <RunChat key={selected.id} run={selected} issue={issueById.get(selected.issueId)} />
              : unstarted ? (
                <div key={unstarted.id} className="h-full overflow-y-auto">
                  <header className="border-b border-border px-4 py-2">
                    <h2 className="truncate text-sm font-medium">{unstarted.title}</h2>
                    <Link to={`${base}/issue/${unstarted.identifier}`} className="font-mono text-xs text-fg-subtle hover:underline">{unstarted.identifier}</Link>
                  </header>
                  <div className="mx-auto max-w-2xl px-4 py-6">
                    <p className="text-sm text-fg-subtle">No chat yet. Start an agent to open one.</p>
                    <IssueAgentPanel issue={unstarted} onChat={(runId) => set('run', runId)} />
                  </div>
                </div>
              ) : <EmptyState className="h-full" icon={<BrainiacAgentIcon size={22} />} title="No task selected" />}
          </div>
        </div>
      )}
    </div>
  );
}

