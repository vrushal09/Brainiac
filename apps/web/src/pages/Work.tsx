import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Workflow } from 'lucide-react';
import type { Automation } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { useWorkspaceRuns } from '@/data/agents';
import { useWorkspaceIssues } from '@/data/issues';
import { restJson } from '@/lib/rest';
import { cn, timeAgo } from '@/lib/utils';
import { inputCls, ListSkeleton } from '@/components/ui/misc';
import { RunStatusBadge } from '@/components/agents/AgentBits';
import { RunChat } from '@/components/agents/RunChat';
import { Approvals } from '@/components/agents/Approvals';
import { AutomationRules } from './SettingsAutomations';
import { workItems, type WorkTab } from './work-items';

const TABS: { id: WorkTab; label: string; empty: string }[] = [
  { id: 'active', label: 'In progress', empty: 'Nothing is in progress. Tasks moved to In progress and working agents show here.' },
  { id: 'review', label: 'Ready for review', empty: 'No agent work is waiting for review.' },
  { id: 'done', label: 'Finished', empty: 'No finished agent runs.' },
];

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
  const set = (key: string, value: string) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'run') next.delete('run');
    return next;
  }, { replace: true });

  const all = useMemo(() => workItems(runs.data, issues.data, { teamId: project?.id, userId: person || undefined }), [runs.data, issues.data, project?.id, person]);
  const list = tab === 'rules' ? [] : all[tab];
  const selected = runs.data.find((r) => r.id === params.get('run')) ?? list.find((i) => i.run)?.run;
  const issueById = useMemo(() => new Map(issues.data.map((i) => [i.id, i])), [issues.data]);
  const name = (uid: string) => (uid === ws.me.userId ? 'You' : ws.memberById.get(uid)?.displayName ?? 'Someone');
  const chip = (active: boolean) => cn('h-7 rounded-md px-2.5 text-sm', active ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <Workflow size={15} className="text-fg-muted" /><h1 className="mr-2 text-sm font-medium">Automations</h1>
        <div className="mr-auto flex flex-wrap gap-1" role="group" aria-label="Show">
          {TABS.map((t) => <button key={t.id} type="button" aria-pressed={tab === t.id} className={chip(tab === t.id)} onClick={() => set('tab', t.id)}>{t.label} <span className="text-fg-subtle">{all[t.id].length}</span></button>)}
          {hasRules && <button type="button" aria-pressed={tab === 'rules'} className={chip(tab === 'rules')} onClick={() => set('tab', 'rules')}>Rules</button>}
        </div>
        {tab !== 'rules' && (
          <select aria-label="Person" className={cn(inputCls, 'h-7 w-44')} value={person} onChange={(e) => set('user', e.target.value)}>
            <option value="">Everyone</option>
            <option value={ws.me.userId}>Only me</option>
            {ws.members.filter((m) => m.userId !== ws.me.userId).map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
          </select>
        )}
      </header>

      {tab === 'rules' ? (
        <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-3xl px-8 py-6"><AutomationRules /></div></div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border md:max-h-none md:w-80 md:border-r md:border-b-0">
            <div className="p-2 empty:hidden"><Approvals /></div>
            {runs.loading || issues.loading ? <div className="p-3"><ListSkeleton rows={4} /></div> : !list.length ? (
              <p className="p-4 text-sm text-fg-muted">{TABS.find((t) => t.id === tab)?.empty}</p>
            ) : (
              <ul className="divide-y divide-border">
                {list.map((item) => {
                  const body = (
                    <>
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-xs text-fg-subtle">{item.identifier}</span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
                      </span>
                      <span className="mt-1 flex items-center gap-2 text-xs text-fg-muted">
                        {item.run?.waiting ? <span className="rounded bg-warning/15 px-1.5 font-medium text-warning">Needs answer</span>
                          : item.run ? <RunStatusBadge status={item.run.status} /> : <span>No agent</span>}
                        <span className="min-w-0 flex-1 truncate">{item.userIds.map(name).join(', ') || 'Unassigned'}</span>
                        <span className="shrink-0 text-fg-subtle">{timeAgo(item.at)}</span>
                      </span>
                    </>
                  );
                  const cls = cn('block w-full px-3 py-2.5 text-left hover:bg-hover', item.run && item.run.id === selected?.id && 'bg-active');
                  return (
                    <li key={item.key}>
                      {item.run
                        ? <button type="button" className={cls} aria-current={item.run.id === selected?.id} onClick={() => set('run', item.run!.id)}>{body}</button>
                        : <Link className={cls} to={`${base}/issue/${item.identifier}`}>{body}</Link>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="min-h-0 min-w-0 flex-1">
            {selected ? <RunChat key={selected.id} run={selected} issue={issueById.get(selected.issueId)} />
              : <p className="p-6 text-sm text-fg-muted">Pick a task with an agent to see what it is doing and reply to it.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

