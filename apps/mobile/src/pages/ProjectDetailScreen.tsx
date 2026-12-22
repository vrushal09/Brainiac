import {
  AGENT_LABEL,
  isAgentDocument,
  parseSchedule,
  type AgentRun,
  type Issue,
  type StatusCategory,
} from '@yg/domain';
import {
  ArrowLeft,
  Bot,
  CalendarClock,
  ChevronRight,
  FileText,
  ListTodo,
  Workflow,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import {
  MobileAvatar,
  MobileEmpty,
  PriorityPill,
  ProjectBadge,
  RunStatusPill,
  StatusGlyph,
} from '@/components/MobilePrimitives';
import { TaskDetailSheet } from '@/components/TaskDetailSheet';
import {
  useMobileAgentRuns,
  useMobileDocuments,
  useMobileIssues,
  useMobileWorkflows,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { cn, timeAgo } from '@/lib/utils';

type SubTab = 'tasks' | 'automations' | 'reports';
type StatusFilter = 'all' | 'started' | 'blocked' | 'todo' | 'completed';

export function ProjectDetailScreen() {
  const { teamId = '' } = useParams();
  const ws = useMobileWorkspace();
  const navigate = useNavigate();
  const team = ws.teamById.get(teamId);

  const allIssues = useMobileIssues(ws);
  const allRuns = useMobileAgentRuns(ws);
  const allWorkflows = useMobileWorkflows(ws);
  const allDocs = useMobileDocuments(ws);

  const [tab, setTab] = useState<SubTab>('tasks');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [selectedIssue, setSelectedIssue] = useState<Issue | null>(null);

  const projectIssues = useMemo(
    () => allIssues.data.filter((i) => i.teamId === teamId),
    [allIssues.data, teamId],
  );
  const projectRuns = useMemo(
    () => allRuns.data.filter((r) => r.teamId === teamId),
    [allRuns.data, teamId],
  );
  const projectWorkflows = useMemo(
    () => allWorkflows.data.filter((w) => w.teamId === teamId),
    [allWorkflows.data, teamId],
  );
  const knownWfDocs = useMemo(
    () =>
      new Set(
        projectWorkflows
          .flatMap((w) => [w.documentId, ...Object.values(w.extraDocuments ?? {})])
          .filter((id): id is string => Boolean(id)),
      ),
    [projectWorkflows],
  );
  const projectDocs = useMemo(
    () => allDocs.data.filter((d) => d.teamId === teamId && isAgentDocument(d, knownWfDocs)),
    [allDocs.data, teamId, knownWfDocs],
  );

  const latestRunByIssue = useMemo(() => {
    const map = new Map<string, AgentRun>();
    for (const r of projectRuns) {
      if (!map.has(r.issueId)) map.set(r.issueId, r);
    }
    return map;
  }, [projectRuns]);

  if (!team) return <Navigate to={`/${ws.workspace.id}/projects`} replace />;

  const matchesFilter = (cat: StatusCategory) => {
    if (filter === 'all') return cat !== 'canceled';
    if (filter === 'todo') return cat === 'unstarted' || cat === 'backlog' || cat === 'triage';
    return cat === filter;
  };

  const shownIssues = projectIssues.filter((i) => matchesFilter(i.statusCategory));

  return (
    <div className="flex h-dvh flex-col bg-bg pt-safe pb-safe">
      {/* Native Stack Header */}
      <header className="shrink-0 border-b border-border bg-panel px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label="Back to projects"
            onClick={() => navigate(`/${ws.workspace.id}/projects`)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl hover:bg-hover active:scale-[0.95]"
          >
            <ArrowLeft size={20} />
          </button>
          <ProjectBadge project={team} size={32} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-bold text-fg">{team.name}</h1>
            <p className="font-mono text-[11px] text-fg-subtle">
              {team.key} · {projectIssues.length} tasks
            </p>
          </div>
        </div>

        {/* Project Sub-Navigation */}
        <div className="mt-2.5 grid grid-cols-3 rounded-2xl bg-bg-subtle p-1">
          {(
            [
              ['tasks', 'Tasks', ListTodo, projectIssues.length],
              ['automations', 'Automations', Workflow, projectRuns.length + projectWorkflows.length],
              ['reports', 'Reports', FileText, projectDocs.length],
            ] as const
          ).map(([id, label, Icon, count]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                void haptic('light');
                setTab(id);
              }}
              className={cn(
                'flex h-9 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition',
                tab === id ? 'bg-elevated text-fg shadow-2xs' : 'text-fg-muted',
              )}
            >
              <Icon size={14} />
              {label}
              {count > 0 && <span className="text-[11px] text-fg-subtle">{count}</span>}
            </button>
          ))}
        </div>
      </header>

      {/* Sub-Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'tasks' && (
          <div className="space-y-3 p-4">
            {/* Horizontal Status Chips */}
            <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
              {(
                [
                  ['all', 'All Open'],
                  ['started', 'In Progress'],
                  ['blocked', 'Blocked'],
                  ['todo', 'Todo'],
                  ['completed', 'Done'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFilter(id)}
                  className={cn(
                    'shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition',
                    filter === id
                      ? 'bg-accent text-accent-fg'
                      : 'border border-border bg-elevated text-fg-muted',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {shownIssues.length === 0 ? (
              <MobileEmpty
                icon={<ListTodo size={22} />}
                title="No tasks in this view"
                body="Tasks from Brainiac PC sync here in real time."
              />
            ) : (
              <div className="space-y-2">
                {shownIssues.map((issue) => {
                  const st = ws.statusById.get(issue.statusId);
                  const run = latestRunByIssue.get(issue.id);
                  const assignee = issue.assigneeIds?.[0]
                    ? ws.memberById.get(issue.assigneeIds[0])
                    : undefined;
                  return (
                    <button
                      key={issue.id}
                      type="button"
                      onClick={() => {
                        void haptic('light');
                        setSelectedIssue(issue);
                      }}
                      className="block w-full rounded-2xl border border-border bg-elevated p-3.5 text-left transition active:scale-[0.99]"
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="mt-0.5">
                          <StatusGlyph category={issue.statusCategory} color={st?.color} size={16} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-fg-subtle">
                              {issue.identifier}
                            </span>
                            <PriorityPill priority={issue.priority} />
                            <span className="ml-auto text-[11px] text-fg-subtle">
                              {timeAgo(issue.updatedAt)}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-sm font-semibold text-fg">
                            {issue.title}
                          </p>
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs text-fg-muted">
                              {assignee ? (
                                <>
                                  <MobileAvatar
                                    id={assignee.userId}
                                    name={assignee.displayName}
                                    photoURL={assignee.photoURL}
                                    size={18}
                                  />
                                  <span className="truncate">{assignee.displayName}</span>
                                </>
                              ) : (
                                <span className="text-fg-subtle">Unassigned</span>
                              )}
                            </div>
                            {run && <RunStatusPill status={run.status} waiting={run.waiting} />}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'automations' && (
          <div className="space-y-5 p-4">
            {/* Active & Recent Agent Runs */}
            <section className="space-y-2.5">
              <h2 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
                Agent Task Runs ({projectRuns.length})
              </h2>
              {projectRuns.length === 0 ? (
                <p className="rounded-2xl border border-border bg-elevated p-4 text-sm text-fg-muted">
                  No agent runs started on this project yet.
                </p>
              ) : (
                projectRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => navigate(`/${ws.workspace.id}/automations/run/${run.id}`)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-border bg-elevated p-3.5 text-left active:scale-[0.99]"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                      <Bot size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-fg-subtle">{run.identifier}</span>
                        <RunStatusPill status={run.status} waiting={run.waiting} />
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold text-fg">{run.issueTitle}</p>
                      <p className="mt-0.5 text-xs text-fg-muted">
                        {AGENT_LABEL[run.agent] ?? run.agent}
                        {run.deviceName ? ` · ${run.deviceName}` : ''} · {timeAgo(run.updatedAt)}
                      </p>
                    </div>
                    <ChevronRight size={17} className="shrink-0 text-fg-subtle" />
                  </button>
                ))
              )}
            </section>

            {/* Scheduled Cron Workflows */}
            <section className="space-y-2.5">
              <h2 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
                Scheduled Workflows ({projectWorkflows.length})
              </h2>
              {projectWorkflows.length === 0 ? (
                <p className="rounded-2xl border border-border bg-elevated p-4 text-sm text-fg-muted">
                  No cron workflows configured on Brainiac PC for this project.
                </p>
              ) : (
                projectWorkflows.map((wf) => {
                  const sched = parseSchedule(wf.schedule);
                  const schedText = 'label' in sched ? sched.label : wf.schedule || 'Manual';
                  return (
                    <div
                      key={wf.id}
                      className="rounded-2xl border border-border bg-elevated p-4 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <CalendarClock size={16} className="shrink-0 text-accent-text" />
                          <h3 className="truncate text-sm font-bold text-fg">{wf.name}</h3>
                        </div>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                            wf.runningSince
                              ? 'bg-accent-soft text-accent-text'
                              : wf.enabled
                                ? 'bg-success/15 text-success'
                                : 'bg-hover text-fg-muted',
                          )}
                        >
                          {wf.runningSince ? 'Running' : wf.enabled ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <p className="line-clamp-2 text-xs text-fg-muted">{wf.task}</p>
                      <div className="flex items-center justify-between text-[11px] text-fg-subtle pt-1">
                        <span>{schedText}</span>
                        {wf.documentId && (
                          <button
                            type="button"
                            onClick={() =>
                              navigate(`/${ws.workspace.id}/reports/${wf.documentId}`)
                            }
                            className="font-semibold text-accent-text"
                          >
                            Read Report →
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </section>
          </div>
        )}

        {tab === 'reports' && (
          <div className="space-y-2.5 p-4">
            {projectDocs.length === 0 ? (
              <MobileEmpty
                icon={<FileText size={22} />}
                title="No reports yet"
                body="Reports and agent notes generated for this project show up here."
              />
            ) : (
              projectDocs.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => navigate(`/${ws.workspace.id}/reports/${d.id}`)}
                  className="flex w-full items-center gap-3 rounded-2xl border border-border bg-elevated p-4 text-left active:scale-[0.99]"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-hover text-fg-muted">
                    <FileText size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-bold text-fg">
                      {d.title || 'Untitled Report'}
                    </h3>
                    <p className="mt-0.5 text-xs text-fg-muted">
                      Updated {timeAgo(d.updatedAt)} · v{d.version}
                    </p>
                  </div>
                  <ChevronRight size={17} className="shrink-0 text-fg-subtle" />
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <TaskDetailSheet
        issue={selectedIssue}
        activeRun={selectedIssue ? latestRunByIssue.get(selectedIssue.id) : null}
        onClose={() => setSelectedIssue(null)}
      />
    </div>
  );
}
