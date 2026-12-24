import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Play } from 'lucide-react';
import { collection, getDocs, limit, query, where } from '@brainiac/localdb/client';
import { assignedBy, isActiveRunStatus, projectRepo, type Activity, type Issue, type Team } from '@brainiac/domain';
import { agentCall, useAgentRepos, useWorkspaceRuns } from '@/data/agents';
import { useWorkspaceIssues } from '@/data/issues';
import { useWorkspaceLoader, type WorkspaceData } from '@/data/workspace';
import type { Membership } from '@/data/memberships';
import { connectThisPc } from '@/components/agents/StartTaskDialog';
import { desktop } from '@/lib/desktop';
import { db } from '@/lib/local';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useProviders } from '@/stores/providers';
import { useSession } from '@/stores/session';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { Spinner } from '@/components/ui/misc';

interface Task {
  issue: Issue;
  status: string;
  /** Why it can't be started; null when it can. */
  blocker: string | null;
}
interface ProjectTasks { key: string; workspaceId: string; workspace: string; name: string; team: Team; uid: string; tasks: Task[] }

/** Loads one workspace's Todo tasks that someone else assigned to me, grouped by project, and hands them up. Renders nothing. */
function Load({ workspaceId, onData }: { workspaceId: string; onData: (id: string, projects: ProjectTasks[]) => void }) {
  const state = useWorkspaceLoader(workspaceId);
  useEffect(() => { if (state.status === 'missing') onData(workspaceId, []); }, [state.status, workspaceId, onData]);
  return state.status === 'ready' ? <LoadTasks ws={state.data} onData={onData} /> : null;
}

function LoadTasks({ ws, onData }: { ws: WorkspaceData; onData: (id: string, projects: ProjectTasks[]) => void }) {
  const issues = useWorkspaceIssues(ws);
  const repos = useAgentRepos(ws);
  const runs = useWorkspaceRuns(ws);
  const todo = useMemo(() => issues.data.filter((i) => i.assigneeIds.includes(ws.me.userId) && i.statusCategory === 'unstarted' && !i.draft && !i.archivedAt && !i.deletedAt), [issues.data, ws.me.userId]);
  const others = useAssignedToMe(ws, todo);
  const loading = issues.loading || repos.loading || runs.loading || !others;
  const projects = useMemo(() => {
    const uid = ws.me.userId;
    const mine = todo.filter((i) => others?.has(i.id));
    return ws.teams.flatMap((team): ProjectTasks[] => {
      const repo = projectRepo(repos.data, team.id);
      const tasks = mine.filter((i) => i.teamId === team.id).map((issue): Task => {
        const own = runs.data.filter((r) => r.issueId === issue.id).sort((a, b) => b.createdAt - a.createdAt);
        const blocker = own.some((r) => isActiveRunStatus(r.status)) ? 'Agent working'
          : own[0]?.status === 'review' ? 'In review'
            : !ws.can('agents.run') ? 'No permission'
              : !repo ? 'No code set up' : null;
        return { issue, status: ws.statusById.get(issue.statusId)?.name ?? '', blocker };
      });
      return tasks.length ? [{ key: team.id, workspaceId: ws.workspace.id, workspace: ws.workspace.name, name: team.name, team, uid, tasks }] : [];
    });
  }, [ws, todo, others, repos.data, runs.data]);
  useEffect(() => { if (!loading) onData(ws.workspace.id, projects); }, [loading, projects, ws.workspace.id, onData]);
  return null;
}

/** The ids of the tasks someone else put me on; null until their history is read. */
function useAssignedToMe(ws: WorkspaceData, issues: Issue[]) {
  const [result, setResult] = useState<{ of: Issue[]; ids: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    let gone = false;
    const uid = ws.me.userId;
    void Promise.all(issues.map(async (issue) => {
      // A history that can't be read leaves the task to its creator.
      const history = await getDocs(query(collection(db, `workspaces/${ws.workspace.id}/issues/${issue.id}/activity`), where('field', '==', 'assigneeIds'), limit(100)))
        .then((s) => s.docs.map((d) => d.data() as unknown as Activity), () => []);
      return assignedBy(history, uid, issue.creatorId) !== uid ? issue.id : null;
    })).then((ids) => { if (!gone) setResult({ of: issues, ids: new Set(ids.filter((id) => id !== null)) }); });
    return () => { gone = true; };
  }, [issues, ws.workspace.id, ws.me.userId]);
  return result?.of === issues ? result.ids : null;
}

/** Those tasks across my workspaces: projects on the left, their tasks on the right. */
export function MyTasksDialog({ memberships, loading: watching, open, onClose, onFound }: {
  memberships: Membership[]; loading: boolean; open: boolean; onClose: () => void; onFound: () => void;
}) {
  const [byWorkspace, setByWorkspace] = useState<Record<string, ProjectTasks[]>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const agent = useProviders((s) => s.data?.selected ?? s.data?.priority?.[0] ?? null);
  const loadProviders = useProviders((s) => s.load);
  useEffect(() => { void loadProviders(); }, [loadProviders]);
  // Stable, so the loaders' effects don't fire on every render.
  const [onData] = useState(() => (id: string, projects: ProjectTasks[]) => setByWorkspace((all) => ({ ...all, [id]: projects })));

  const projects = memberships.flatMap((m) => byWorkspace[m.id] ?? []);
  const loading = memberships.some((m) => !byWorkspace[m.id]);
  const shown = projects.find((p) => p.key === selected) ?? projects[0];
  const found = projects.length > 0;
  useEffect(() => { if (found) onFound(); }, [found, onFound]);

  const startable = (list: ProjectTasks[]) => list.flatMap((p) => p.tasks.filter((t) => !t.blocker && !starting.has(t.issue.id)).map((t) => ({ p, t })));
  const start = async (list: { p: ProjectTasks; t: Task }[]) => {
    const ids = list.map((x) => x.t.issue.id);
    setStarting((s) => new Set([...s, ...ids]));
    let started = 0;
    const connected = new Set<string>();
    for (const { p, t } of list) {
      const base = { workspaceId: p.workspaceId, issueId: t.issue.id, ...(agent ? { agent } : {}) };
      try {
        // The desktop app runs it on this PC; a browser hands it to any free device.
        if (desktop) {
          if (!connected.has(p.workspaceId)) { await connectThisPc(p.workspaceId, p.uid); connected.add(p.workspaceId); }
          await agentCall({ action: 'startTask', ...base, fromStatusId: t.issue.statusId });
        } else await agentCall({ action: 'startRun', ...base });
        started++;
      } catch (e) {
        toast.error(`${t.issue.identifier}: ${errorMessage(e)}`);
      }
      setStarting((s) => new Set([...s].filter((id) => id !== t.issue.id)));
    }
    if (started) toast.success(started === 1 ? 'Brainiac is on it' : `Agents are on ${started} tasks`);
  };

  return (
    <>
      {watching && memberships.map((m) => <Load key={m.id} workspaceId={m.id} onData={onData} />)}
      <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="My tasks" className="w-[min(860px,calc(100vw-24px))] max-w-none">
        <div className="flex items-center justify-end gap-2 border-b border-border px-4 py-2">
          <Button variant="primary" disabled={!startable(projects).length || starting.size > 0} onClick={() => void start(startable(projects))}><Play size={12} />Start all</Button>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
        {!shown ? (loading ? <div className="p-8"><Spinner /></div> : <p className="p-8 text-center text-sm text-fg-subtle">Nothing in Todo that someone else assigned to you.</p>) : (
          <div className="flex h-[55dvh] min-h-0">
            <ul className="w-64 shrink-0 space-y-1 overflow-y-auto border-r border-border p-2" aria-label="Projects">
              {projects.map((p) => (
                <li key={p.key} className={cn('flex items-center gap-1 rounded-md pr-1', p.key === shown.key ? 'bg-hover' : 'hover:bg-hover')}>
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left" aria-current={p.key === shown.key} onClick={() => setSelected(p.key)}>
                    <ProjectIcon project={p.team} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{p.name} <span className="text-xs text-fg-subtle">{p.tasks.length}</span></span>
                      {memberships.length > 1 && <span className="block truncate text-xs text-fg-subtle">{p.workspace}</span>}
                    </span>
                  </button>
                  <Button size="sm" variant="ghost" disabled={!startable([p]).length} aria-label={`Start all in ${p.name}`} onClick={() => void start(startable([p]))}><Play size={12} />Start</Button>
                </li>
              ))}
            </ul>
            <ul className="min-w-0 flex-1 divide-y divide-border overflow-y-auto px-3" aria-label={`Tasks in ${shown.name}`}>
              {shown.tasks.map((t) => (
                <li key={t.issue.id} className="flex items-center gap-3 py-2">
                  <Link to={`/${shown.workspaceId}/issue/${t.issue.identifier}`} onClick={onClose} className="min-w-0 flex-1 hover:underline">
                    <span className="block truncate text-sm">{t.issue.title}</span>
                    <span className="block text-xs text-fg-subtle">{t.issue.identifier} · {t.status}</span>
                  </Link>
                  {t.blocker ? <span className="shrink-0 text-xs text-fg-muted">{t.blocker}</span> : (
                    <Button size="sm" disabled={starting.has(t.issue.id)} onClick={() => void start([{ p: shown, t }])}>
                      <Play size={12} />{starting.has(t.issue.id) ? 'Starting…' : 'Start'}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Dialog>
    </>
  );
}

/** Opens by itself once after signing in, when something is assigned to me. */
export function useMyTasksPopup() {
  const uid = useSession((s) => s.user?.uid ?? '');
  const key = `brainiac.myTasks.${uid}`;
  const [state, setState] = useState<'auto' | 'open' | 'closed'>(() => (sessionStorage.getItem(key) ? 'closed' : 'auto'));
  const [found, setFound] = useState(false);
  const [onFound] = useState(() => () => setFound(true));
  return {
    loading: state !== 'closed',
    open: state === 'open' || (state === 'auto' && found),
    onFound,
    show: () => setState('open'),
    close: () => { sessionStorage.setItem(key, '1'); setState('closed'); },
  };
}
