import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  ArrowLeft, CalendarClock, ChevronRight, CircleAlert, CircleCheck, Clock, FileCode2, FileText,
  LoaderCircle, MessageSquare, Pencil, Play, Plus, SendHorizontal, SlidersHorizontal, Sparkles, Trash2,
} from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import {
  canAccessChat, MAX_PACKAGES, MAX_SECRETS, MAX_SEND_TO, MAX_TASK_LENGTH, nextCronRun, parsePackage, parseSchedule,
  SECRET_NAME, teamChatId, type Workflow, type WorkflowChatMessage, type WorkflowChatPatch, type WorkflowChatResult, type WorkflowRun,
} from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { useWorkflowRuns, useWorkflows, workflowCall } from '@/data/workflows';
import { errorMessage } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, Field, inputCls, ListSkeleton } from '@/components/ui/misc';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { DictateButton } from '@/components/chat/DictateButton';
import { MessageActions } from '@/components/chat/MessageActions';
import { groupWorkflowsByProject } from './project-groups';

const whenText = (ms: number) => new Date(ms).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const scheduleLabel = (w: Pick<Workflow, 'schedule'>) => { const p = parseSchedule(w.schedule); return 'label' in p ? p.label : w.schedule; };
const duration = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/**
 * Workflows: a task written in plain words, run by an agent on this PC on a schedule or by hand.
 * Grouped by Project -> Workflow -> Runs. Each workflow can be edited in chat or deleted (runs are read-only).
 */
export function WorkflowsPage() {
  const ws = useWorkspace();
  const { project } = useProjectScope();
  const { data, loading, error } = useWorkflows(ws, project?.id);
  const [params, setParams] = useSearchParams();
  const [settingsFor, setSettingsFor] = useState<Workflow | 'new' | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [expandedWorkflows, setExpandedWorkflows] = useState<Record<string, boolean>>({});

  const canEdit = ws.can('projects.update');
  const canCreate = !!project && canEdit;

  const list = useMemo(() => data.filter((w) => w.test && ws.teamById.has(w.teamId)).sort((a, b) => a.name.localeCompare(b.name)), [data, ws.teamById]);
  const groups = useMemo(() => groupWorkflowsByProject(list, ws.teamById), [list, ws.teamById]);
  const selected = list.find((w) => w.id === params.get('id')) ?? list[0] ?? null;
  const selectedRunId = params.get('run');
  const chatMode = params.get('mode') === 'chat';

  const setSelection = (workflowId: string, opts?: { runId?: string | null; mode?: 'chat' | null }) => {
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('id', workflowId);
      if (opts?.runId) next.set('run', opts.runId); else next.delete('run');
      if (opts?.mode === 'chat') next.set('mode', 'chat'); else next.delete('mode');
      return next;
    }, { replace: true });
  };

  const toggleProject = (teamId: string) => setCollapsedProjects((prev) => ({ ...prev, [teamId]: !prev[teamId] }));
  const isWorkflowExpanded = (wId: string) => expandedWorkflows[wId] ?? (wId === selected?.id);
  const toggleWorkflow = (wId: string) => setExpandedWorkflows((prev) => ({ ...prev, [wId]: !isWorkflowExpanded(wId) }));

  const deleteWorkflow = async (w: Workflow) => {
    if (!confirm(`Delete “${w.name}”? Its run history goes too; the documents it wrote stay.`)) return;
    try {
      await workflowCall({ action: 'delete', workspaceId: ws.workspace.id, workflowId: w.id });
      toast.success('Workflow deleted');
      if (selected?.id === w.id) {
        setParams((p) => {
          const next = new URLSearchParams(p);
          next.delete('id');
          next.delete('run');
          next.delete('mode');
          return next;
        }, { replace: true });
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const openChatEdit = (w: Workflow) => {
    setSelection(w.id, { mode: 'chat' });
  };

  const dialogTeamId = settingsFor === 'new' ? project?.id : settingsFor?.teamId;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <CalendarClock size={15} className="text-fg-muted" /><h1 className="mr-auto text-sm font-medium">Workflows</h1>
        {canCreate && <Button variant="primary" onClick={() => setSettingsFor('new')}><Plus size={14} />New workflow</Button>}
      </header>
      {error ? <div className="p-6"><EmptyState title="Couldn’t load workflows" body={error.message} /></div>
        : loading ? <div className="p-4"><ListSkeleton rows={3} /></div>
        : list.length === 0 ? (
          <div className="p-6">
            <EmptyState icon={<CalendarClock size={20} />} title="No workflows yet"
              body={project ? 'Describe a task and an agent does it for you, now or on a schedule. For example “Every Monday at 9am, list overdue issues and who owns them.”' : 'Open a project and choose Workflows to create one.'} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <nav aria-label="Workflows" className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border md:max-h-none md:w-80 md:border-r md:border-b-0">
              <div className="space-y-1 p-1.5">
                {groups.map(({ team, workflows }) => {
                  const open = !collapsedProjects[team.id];
                  return (
                    <section key={team.id} aria-label={team.name}>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => toggleProject(team.id)}
                        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg"
                      >
                        <ChevronRight size={13} className={cn('shrink-0 transition-transform', open && 'rotate-90')} />
                        <ProjectIcon project={team} size={16} />
                        <span className="min-w-0 flex-1 truncate">{team.name}</span>
                        <span className="text-[11px] text-fg-subtle">{workflows.length}</span>
                      </button>
                      {open && (
                        <ul className="mt-0.5 space-y-0.5 pl-3">
                          {workflows.map((w) => (
                            <WorkflowTreeItem
                              key={w.id}
                              workflow={w}
                              selected={w.id === selected?.id && !selectedRunId}
                              selectedRunId={w.id === selected?.id ? selectedRunId : null}
                              expanded={isWorkflowExpanded(w.id)}
                              canEdit={canEdit}
                              onToggle={() => toggleWorkflow(w.id)}
                              onOpen={() => setSelection(w.id)}
                              onOpenRun={(runId) => setSelection(w.id, { runId })}
                              onEdit={() => openChatEdit(w)}
                              onDelete={() => void deleteWorkflow(w)}
                            />
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>
              <p className="px-3 pt-2 pb-3 text-xs text-fg-subtle">
                The agent runs on this PC with your Claude Code sign-in, so Brainiac must be open. Reports land on the Documents page.
              </p>
            </nav>
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
              {selected && (
                <WorkflowPane
                  key={selected.id}
                  workflow={selected}
                  selectedRunId={selectedRunId}
                  chatMode={chatMode}
                  editable={canEdit}
                  onSelectRun={(runId) => setSelection(selected.id, { runId })}
                  onOpenChat={() => setSelection(selected.id, { mode: 'chat' })}
                  onOpenDetails={() => setSelection(selected.id)}
                  onOpenSettings={() => setSettingsFor(selected)}
                  onDelete={() => void deleteWorkflow(selected)}
                />
              )}
            </div>
          </div>
        )}
      {settingsFor && dialogTeamId && (
        <WorkflowDialog teamId={dialogTeamId} workflow={settingsFor === 'new' ? null : settingsFor} onClose={() => setSettingsFor(null)} />
      )}
    </div>
  );
}

/** One workflow node under a project, with Edit/Delete actions on the workflow itself and nested read-only Runs underneath. */
function WorkflowTreeItem({
  workflow: w, selected, selectedRunId, expanded, canEdit, onToggle, onOpen, onOpenRun, onEdit, onDelete,
}: {
  workflow: Workflow;
  selected: boolean;
  selectedRunId: string | null;
  expanded: boolean;
  canEdit: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onOpenRun: (runId: string) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const ws = useWorkspace();
  const runs = useWorkflowRuns(ws, expanded && w.test !== 'testing' ? w.id : null, 25);
  const checking = w.test === 'testing';
  const isRunning = !!w.runningSince && !checking;
  const active = !!w.cron && w.enabled && w.test === 'passed';
  const line = checking ? 'Checking the task'
    : w.test === 'failed' ? 'Check failed'
    : active && w.nextRunAt ? `Next ${whenText(w.nextRunAt)}`
    : w.lastRunAt ? `Last run ${timeAgo(w.lastRunAt)}` : 'Not run yet';

  return (
    <li>
      <div className={cn('group flex items-center gap-0.5 rounded-md pr-1 transition-colors hover:bg-hover', selected && 'bg-active')}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} runs for ${w.name}`}
          className="flex h-7 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:text-fg"
        >
          <ChevronRight size={12} className={cn('transition-transform', expanded && 'rotate-90')} />
        </button>
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open ${w.name}`}
          aria-current={selected || undefined}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-accent"
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-sm font-medium">{w.name}</span>
              {!!w.cron && w.enabled && <Clock size={11} aria-label="Runs by itself" className="shrink-0 text-accent-text" />}
            </span>
            <span className="block truncate text-[11px] text-fg-muted">{line}</span>
          </span>
          <RowDot w={w} />
        </button>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={onEdit}
              disabled={checking}
              title={`Edit ${w.name} in chat`}
              aria-label={`Edit ${w.name}`}
              className="flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-bg hover:text-fg disabled:opacity-40"
            >
              <Pencil size={12} />
            </button>
            <button
              type="button"
              onClick={onDelete}
              disabled={checking || isRunning}
              title={`Delete ${w.name}`}
              aria-label={`Delete ${w.name}`}
              className="flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-bg hover:text-danger disabled:opacity-40"
            >
              <Trash2 size={12} />
            </button>
          </div>
        )}
      </div>

      {expanded && !checking && (
        <ul className="mt-0.5 ml-4 space-y-0.5 border-l border-border pl-2" aria-label={`Runs of ${w.name}`}>
          {runs.loading ? (
            <li className="px-2 py-1 text-xs text-fg-subtle">Loading runs…</li>
          ) : runs.data.length === 0 ? (
            <li className="px-2 py-1 text-xs text-fg-subtle">No runs yet</li>
          ) : (
            runs.data.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onOpenRun(r.id)}
                  aria-current={selectedRunId === r.id || undefined}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent',
                    selectedRunId === r.id && 'bg-active text-fg',
                  )}
                >
                  {r.status === 'ok'
                    ? <CircleCheck size={12} className="shrink-0 text-success" aria-label="Succeeded" />
                    : <CircleAlert size={12} className="shrink-0 text-danger" aria-label="Failed" />}
                  <span className="min-w-0 flex-1 truncate tabular-nums">{whenText(r.at)}</span>
                  <span className="shrink-0 text-[11px] text-fg-subtle">{duration(r.durationMs)}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </li>
  );
}

function Badge({ tone, children }: { tone: 'ok' | 'error' | 'off' | 'busy'; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs', tone === 'ok' && 'bg-success/10 text-success', tone === 'error' && 'bg-danger/10 text-danger', tone === 'off' && 'bg-hover text-fg-muted', tone === 'busy' && 'bg-accent-soft text-accent-text')}>
      {children}
    </span>
  );
}

/** What the workflow is doing now: checking, failed, ready (for a moment after a check passes), running, or its schedule state. */
function StatusBadge({ w }: { w: Workflow }) {
  const was = useRef(w.test);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (was.current === 'testing' && w.test === 'passed') {
      setReady(true);
      const timer = setTimeout(() => setReady(false), 6000);
      was.current = w.test;
      return () => clearTimeout(timer);
    }
    was.current = w.test;
  }, [w.test]);
  if (w.test === 'testing') return <Badge tone="busy"><LoaderCircle size={11} className="animate-spin" />Checking…</Badge>;
  if (w.test === 'failed') return <Badge tone="error"><CircleAlert size={11} />Check failed</Badge>;
  if (ready) return <Badge tone="ok"><CircleCheck size={11} />Ready</Badge>;
  if (w.runningSince) return <Badge tone="busy"><LoaderCircle size={11} className="animate-spin" />Running…</Badge>;
  if (w.lastStatus === 'error') return <Badge tone="error"><CircleAlert size={11} />Last run failed</Badge>;
  if (!w.cron) return <Badge tone="off">Manual</Badge>;
  return w.enabled ? <Badge tone="ok">On</Badge> : <Badge tone="off">Paused</Badge>;
}

/** A small mark for the state, so the list stays quiet: the full word is on the right. */
function RowDot({ w }: { w: Workflow }) {
  if (w.test === 'testing' || w.runningSince) return <LoaderCircle size={13} className="shrink-0 animate-spin text-accent-text" aria-label="Working" />;
  if (w.test === 'failed' || w.lastStatus === 'error') return <CircleAlert size={13} className="shrink-0 text-danger" aria-label="Failed" />;
  if (w.cron && !w.enabled) return <span className="shrink-0 text-[11px] text-fg-subtle">Paused</span>;
  return null;
}

/** Right pane: shows a selected run, the edit chat, or the workflow's details and runs. */
function WorkflowPane({
  workflow: w, selectedRunId, chatMode, editable, onSelectRun, onOpenChat, onOpenDetails, onOpenSettings, onDelete,
}: {
  workflow: Workflow;
  selectedRunId: string | null;
  chatMode: boolean;
  editable: boolean;
  onSelectRun: (runId: string | null) => void;
  onOpenChat: () => void;
  onOpenDetails: () => void;
  onOpenSettings: () => void;
  onDelete: () => void;
}) {
  const ws = useWorkspace();
  const team = ws.teamById.get(w.teamId);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'details' | 'runs'>('details');
  const runs = useWorkflowRuns(ws, w.test === 'testing' ? null : w.id, 100);
  const selectedRun = selectedRunId ? runs.data.find((r) => r.id === selectedRunId) ?? null : null;

  const scheduled = !!w.cron;
  const checking = w.test === 'testing';
  const checkFailed = w.test === 'failed';
  const isRunning = !!w.runningSince && !checking;
  const active = scheduled && w.enabled && !checking && !checkFailed;
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await fn(); if (done) toast.success(done); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const id = { workspaceId: ws.workspace.id, workflowId: w.id };

  if (selectedRunId) {
    return (
      <RunDetailsView
        workflow={w}
        run={selectedRun}
        loading={runs.loading}
        editable={editable}
        onBack={() => onSelectRun(null)}
        onFixInChat={onOpenChat}
      />
    );
  }

  if (chatMode && editable && !checking) {
    return (
      <WorkflowEditChat
        workflow={w}
        runs={runs.data}
        busyAction={busy || isRunning}
        onBack={onOpenDetails}
        onOpenSettings={onOpenSettings}
        onRun={() => void act(() => workflowCall({ action: 'run', ...id }), checkFailed ? 'Checking again…' : 'Started. The report appears on the Documents page.')}
      />
    );
  }

  return (
    <article aria-label={w.name} className="mx-auto max-w-2xl space-y-5 px-4 py-5 md:px-8">
      <header className="flex flex-wrap items-center gap-2.5">
        {team && <ProjectIcon project={team} size={26} />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold">{w.name}</h2>
          {team && <p className="text-sm text-fg-muted">{team.name}</p>}
        </div>
        <StatusBadge w={w} />
      </header>

      {!checking && (
        <div role="group" aria-label="View" className="flex gap-1">
          {(['details', 'runs'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
              className={cn('inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm', view === v ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover')}>
              {v === 'details' ? 'Details' : 'Runs'}
              {v === 'runs' && !runs.loading && runs.data.length > 0 && <span className="text-xs text-fg-subtle">{runs.data.length}</span>}
            </button>
          ))}
          {editable && (
            <button type="button" onClick={onOpenChat}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm text-fg-muted hover:bg-hover hover:text-fg">
              <MessageSquare size={13} />Edit in chat
            </button>
          )}
        </div>
      )}

      {view === 'runs' && !checking ? <RunList runs={runs} workflow={w} onSelectRun={(runId) => onSelectRun(runId)} /> : <>
        <section>
          <h3 className="mb-1 text-xs font-medium text-fg-subtle">Task</h3>
          <p className="text-sm leading-relaxed whitespace-pre-wrap">{w.task}</p>
        </section>

        {checking && <p role="status" className="rounded-md bg-accent-soft px-3 py-2 text-sm text-accent-text">The agent is doing the task once to check it works. This can take a few minutes; you can close this.</p>}
        {checkFailed && <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">The check did not pass, so it will not run on its own yet. {w.testError}</p>}

        {!checking && (
          <dl className="grid gap-y-1.5 text-sm">
            <Row label="When">{scheduled ? scheduleLabel(w) : 'Only when you run it'}</Row>
            <Row label="Next run">{active && w.nextRunAt ? whenText(w.nextRunAt) : '—'}</Row>
            <Row label="Last run">{w.lastRunAt ? `${timeAgo(w.lastRunAt)}${w.lastSummary ? ` · ${w.lastSummary}` : ''}` : 'Not run yet'}</Row>
            <Row label="Access">{w.allowCommands ? 'Can run commands' : 'Reads and writes documents only'}</Row>
            {!!w.secretNames?.length && <Row label="Secrets">{w.secretNames.join(', ')} <span className="text-fg-subtle">(encrypted)</span></Row>}
            {!!w.packages?.length && <Row label="Packages">{w.packages.join(', ')}</Row>}
            <Row label="Sends to">{w.sendTo?.length ? w.sendTo.map((t) => sendLabel(ws, t)).join(', ') : <span className="text-fg-subtle">No chat. Choose one under Settings.</span>}</Row>
          </dl>
        )}
        {!checkFailed && w.lastStatus === 'error' && w.lastError && <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{w.lastError}</p>}

        <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
          {editable && checkFailed && <Button variant="primary" disabled={busy} onClick={() => act(() => workflowCall({ action: 'run', ...id }), 'Checking again…')}><Play size={13} />Check again</Button>}
          {editable && !checkFailed && !checking && <>
            <Button variant={active ? 'secondary' : 'primary'} disabled={busy || isRunning} onClick={() => act(() => workflowCall({ action: 'run', ...id }), 'Started. The report appears on the Documents page.')}><Play size={13} />Run now</Button>
            {scheduled && <Button disabled={busy} onClick={() => act(() => workflowCall({ action: 'update', ...id, workflow: { enabled: !w.enabled } }))}>{w.enabled ? 'Pause schedule' : 'Turn on schedule'}</Button>}
          </>}
          {editable && !checking && <Button onClick={onOpenChat}><Pencil size={13} />Edit</Button>}
          {editable && !checking && <Button variant="ghost" onClick={onOpenSettings}><SlidersHorizontal size={13} />Settings</Button>}
          {w.documentId && !checking && <Link to={`/${ws.workspace.id}/team/${w.teamId}/docs/${w.documentId}`} className="inline-flex h-7 items-center rounded-md px-2.5 text-sm text-fg-muted hover:bg-hover hover:text-fg">Open report</Link>}
          {editable && <Button variant="ghost" className="ml-auto text-danger" disabled={busy || isRunning || checking} aria-label={`Delete ${w.name}`} onClick={onDelete}>
            <Trash2 size={13} />Delete
          </Button>}
        </div>
      </>}
    </article>
  );
}

/** Read-only details for a single workflow run selected in the sidebar tree. No edit or delete actions here. */
function RunDetailsView({
  workflow: w, run, loading, editable, onBack, onFixInChat,
}: {
  workflow: Workflow;
  run: WorkflowRun | null;
  loading: boolean;
  editable: boolean;
  onBack: () => void;
  onFixInChat: () => void;
}) {
  const ws = useWorkspace();
  const team = ws.teamById.get(w.teamId);
  if (loading) return <div className="p-6"><ListSkeleton rows={3} /></div>;
  if (!run) {
    return (
      <div className="p-6">
        <EmptyState title="Run not found" body="This run may have expired." />
        <div className="mt-3 flex justify-center"><Button onClick={onBack}><ArrowLeft size={13} />Back to {w.name}</Button></div>
      </div>
    );
  }
  return (
    <article aria-label={`Run of ${w.name}`} className="mx-auto max-w-2xl space-y-4 px-4 py-5 md:px-8">
      <div className="flex items-center gap-2 text-xs text-fg-muted">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-fg">
          <ArrowLeft size={12} />{w.name}
        </button>
        <span>/</span>
        <span>Run</span>
      </div>
      <header className="flex flex-wrap items-center gap-2.5">
        {team && <ProjectIcon project={team} size={24} />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{whenText(run.at)}</h2>
          <p className="text-xs text-fg-muted">
            {team ? `${team.name} · ` : ''}{run.test ? 'Test run' : run.manual ? 'Run by hand' : 'Scheduled run'} · {duration(run.durationMs)}
          </p>
        </div>
        {run.status === 'ok'
          ? <Badge tone="ok"><CircleCheck size={11} />Succeeded</Badge>
          : <Badge tone="error"><CircleAlert size={11} />Failed</Badge>}
      </header>

      {run.error && (
        <div role="alert" className="space-y-2 rounded-md bg-danger/10 px-3 py-2.5 text-sm text-danger">
          <p className="whitespace-pre-wrap">{run.error}</p>
          {editable && (
            <Button size="sm" onClick={onFixInChat}><MessageSquare size={12} />Fix workflow in chat</Button>
          )}
        </div>
      )}

      {run.output ? (
        <section>
          <h3 className="mb-1.5 text-xs font-medium text-fg-subtle">Output</h3>
          <div className="prose-yg rounded-md border border-border bg-bg px-4 py-3">
            <Markdown remarkPlugins={[remarkGfm]}>{run.output}</Markdown>
          </div>
        </section>
      ) : !run.error && (
        <p className="text-sm text-fg-muted">{run.summary || 'No output recorded.'}</p>
      )}

      {run.sendError && <p className="text-xs text-danger">{run.sendError}</p>}

      {run.documents.length > 0 && (
        <section>
          <h3 className="mb-1 text-xs font-medium text-fg-subtle">Documents written</h3>
          <div className="flex flex-wrap gap-2 text-sm">
            {run.documents.map((title, i) => {
              const docId = run.documentIds?.[i];
              return docId ? (
                <Link key={docId} to={`/${ws.workspace.id}/team/${w.teamId}/docs/${docId}`} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-accent-text hover:bg-hover">
                  <FileText size={13} />{title}
                </Link>
              ) : <span key={title} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1">{title}</span>;
            })}
          </div>
        </section>
      )}
    </article>
  );
}

interface ChatTurn extends WorkflowChatMessage {
  changes?: WorkflowChatPatch;
  updateError?: string;
}

/** Chat view for editing or debugging a workflow with its full configuration, files, and recent errors as context. */
function WorkflowEditChat({
  workflow: w, runs, busyAction, onBack, onOpenSettings, onRun,
}: {
  workflow: Workflow;
  runs: WorkflowRun[];
  busyAction: boolean;
  onBack: () => void;
  onOpenSettings: () => void;
  onRun: () => void;
}) {
  const ws = useWorkspace();
  const team = ws.teamById.get(w.teamId);
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [showFile, setShowFile] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages.length, sending]);

  const latestError = w.test === 'failed' ? w.testError : w.lastStatus === 'error' ? w.lastError : runs[0]?.error ?? null;
  const workflowFileJson = useMemo(() => JSON.stringify({
    name: w.name,
    project: team?.name ?? w.teamId,
    task: w.task,
    schedule: w.schedule || '(manual only)',
    cron: w.cron,
    enabled: w.enabled,
    allowCommands: w.allowCommands,
    packages: w.packages ?? [],
    secretNames: w.secretNames ?? [],
    test: w.test,
    testError: w.testError,
    lastStatus: w.lastStatus,
    lastError: w.lastError,
  }, null, 2), [w, team?.name]);

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    const history: WorkflowChatMessage[] = messages.slice(-12).map(({ role, text: t }) => ({ role, text: t }));
    setMessages((prev) => [...prev, { role: 'user', text: trimmed }]);
    setDraft('');
    setSending(true);
    try {
      const res = await workflowCall<WorkflowChatResult>({
        action: 'chat',
        workspaceId: ws.workspace.id,
        workflowId: w.id,
        message: trimmed,
        history,
      });
      setMessages((prev) => [...prev, {
        role: 'assistant',
        text: res.reply,
        ...(res.updated && res.changes ? { changes: res.changes } : {}),
        ...(res.updateError ? { updateError: res.updateError } : {}),
      }]);
      if (res.updated) toast.success('Workflow updated');
    } catch (e) {
      toast.error(errorMessage(e));
      setMessages((prev) => prev.slice(0, -1));
      setDraft(trimmed);
    } finally {
      setSending(false);
    }
  };

  const quickPrompts = [
    ...(latestError ? ['Explain why the last run failed and fix the workflow task'] : []),
    'Review and improve the task instructions',
    'Change the schedule to run every weekday at 9am',
  ];

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`Edit ${w.name} in chat`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Button size="sm" variant="ghost" onClick={onBack} aria-label="Back to workflow details"><ArrowLeft size={13} />Details</Button>
        {team && <ProjectIcon project={team} size={18} />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{w.name}</h2>
          <p className="truncate text-xs text-fg-muted">Edit workflow with AI · context & files attached</p>
        </div>
        <StatusBadge w={w} />
        <Button size="sm" variant="ghost" onClick={onOpenSettings}><SlidersHorizontal size={13} />Settings</Button>
        <Button size="sm" variant="primary" disabled={busyAction || sending} onClick={onRun}>
          <Play size={12} />{w.test === 'failed' ? 'Check again' : 'Run now'}
        </Button>
      </header>

      <div className="border-b border-border bg-panel/60 px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-fg-muted">Attached context:</span>
          <button
            type="button"
            onClick={() => setShowFile((v) => !v)}
            aria-expanded={showFile}
            className="inline-flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-fg hover:bg-hover"
          >
            <FileCode2 size={12} className="text-accent-text" />workflow.json
          </button>
          {w.documentId && (
            <Link to={`/${ws.workspace.id}/team/${w.teamId}/docs/${w.documentId}`} className="inline-flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-fg hover:bg-hover">
              <FileText size={12} className="text-accent-text" />report.md
            </Link>
          )}
          {runs.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-fg-muted">
              {Math.min(3, runs.length)} recent {runs.length === 1 ? 'run' : 'runs'}
            </span>
          )}
          {latestError && (
            <span className="inline-flex max-w-full items-center gap-1 truncate rounded bg-danger/10 px-2 py-0.5 text-danger" title={latestError}>
              <CircleAlert size={12} className="shrink-0" /><span className="truncate">{latestError}</span>
            </span>
          )}
        </div>
        {showFile && (
          <pre className="mt-2 max-h-48 overflow-auto rounded-md border border-border bg-bg p-2.5 font-mono text-[11px] leading-relaxed text-fg-muted">{workflowFileJson}</pre>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" role="log" aria-live="polite">
        <div className="mx-auto max-w-3xl space-y-3">
          {messages.length === 0 && !sending && (
            <div className="space-y-3 rounded-lg border border-border bg-panel/40 p-4">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-text"><Sparkles size={14} /></span>
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <p className="font-medium">Modify or fix “{w.name}”</p>
                  <p className="text-fg-muted">
                    Ask me to debug errors from recent runs, update the task prompt, adjust the schedule, or configure packages. Changes are applied directly to this workflow.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 pl-8">
                {quickPrompts.map((p) => (
                  <button key={p} type="button" onClick={() => void sendMessage(p)}
                    className="rounded-full border border-border bg-bg px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-accent hover:text-fg">
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => (
            m.role === 'user' ? (
              <div key={i} className="ml-auto w-fit max-w-[85%] rounded-lg bg-accent-soft px-3 py-2 text-sm break-words whitespace-pre-wrap">
                {m.text}
              </div>
            ) : (
              <div key={i} className="group flex gap-2.5">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-text"><BrainiacAgentIcon size={14} /></span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="prose-yg text-sm break-words [&>:first-child]:mt-0 [&>:last-child]:mb-0">
                    <Markdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{m.text}</Markdown>
                  </div>
                  {m.changes && (
                    <p className="inline-flex items-center gap-1.5 rounded-md bg-success/10 px-2.5 py-1 text-xs text-success">
                      <CircleCheck size={12} />Applied changes: {Object.keys(m.changes).join(', ')}
                    </p>
                  )}
                  {m.updateError && (
                    <p role="alert" className="inline-flex items-center gap-1.5 rounded-md bg-danger/10 px-2.5 py-1 text-xs text-danger">
                      <CircleAlert size={12} />Could not apply update: {m.updateError}
                    </p>
                  )}
                  <MessageActions text={m.text} />
                </div>
              </div>
            )
          ))}

          {sending && (
            <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
              <LoaderCircle size={14} className="animate-spin text-accent" />Thinking…
            </p>
          )}
          <div ref={end} />
        </div>
      </div>

      <form className="flex items-end gap-2 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); void sendMessage(draft); }}>
        <textarea
          ref={box}
          aria-label={`Message to edit ${w.name}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          disabled={sending}
          placeholder="Describe what to fix or change in this workflow (Enter to send, Shift+Enter for a new line)"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void sendMessage(draft); } }}
          className="field-sizing-content max-h-40 min-h-12 flex-1 resize-none rounded-md border border-border bg-bg p-2.5 text-sm outline-none placeholder:text-fg-subtle focus:border-accent focus:ring-2 focus:ring-accent/20 disabled:opacity-60"
        />
        <DictateButton target={box} disabled={sending} />
        <Button size="md" variant="primary" type="submit" disabled={sending || !draft.trim()} aria-label="Send">
          <SendHorizontal size={14} />Send
        </Button>
      </form>
    </section>
  );
}

/** Every run, newest first. A click on one shows what the agent said and which documents it wrote. */
function RunList({ runs, workflow: w, onSelectRun }: { runs: ReturnType<typeof useWorkflowRuns>; workflow: Workflow; onSelectRun: (runId: string) => void }) {
  const ws = useWorkspace();
  const [open, setOpen] = useState<string | null>(null);
  if (runs.loading) return <p className="text-sm text-fg-subtle">Loading…</p>;
  if (runs.data.length === 0) return <p className="text-sm text-fg-subtle">No runs yet. Runs are kept for 30 days.</p>;
  return (
    <ul className="divide-y divide-border rounded-md border border-border text-sm" aria-label="Runs">
      {runs.data.map((r) => {
        const isOpen = open === r.id;
        const text = r.error ?? r.summary;
        return (
          <li key={r.id}>
            <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover">
              {r.status === 'ok' ? <CircleCheck size={14} className="shrink-0 text-success" aria-label="Succeeded" /> : <CircleAlert size={14} className="shrink-0 text-danger" aria-label="Failed" />}
              <span className="shrink-0 tabular-nums">{whenText(r.at)}</span>
              <span className="shrink-0 text-fg-subtle">{r.test ? 'Test' : r.manual ? 'By hand' : 'Scheduled'} · {duration(r.durationMs)}</span>
              {!isOpen && <span className="min-w-0 flex-1 truncate text-fg-muted">{text}</span>}
            </button>
            {isOpen && (
              <div className="space-y-2 px-3 pb-3 pl-9">
                {r.error ? <p className="whitespace-pre-wrap text-danger">{r.error}</p>
                  : r.output ? <div className="prose-yg max-h-96 overflow-y-auto rounded-md border border-border bg-bg px-3 py-2"><Markdown remarkPlugins={[remarkGfm]}>{r.output}</Markdown></div>
                  : <p className="text-fg-muted">{r.summary || 'No output.'}</p>}
                {r.sendError && <p className="text-xs text-danger">{r.sendError}</p>}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle">
                  {r.documents.length > 0 && (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      In Documents:
                      {r.documents.map((title, i) => {
                        const id = r.documentIds?.[i];
                        return id ? <Link key={id} to={`/${ws.workspace.id}/team/${w.teamId}/docs/${id}`} className="text-accent-text hover:underline">{title}</Link> : <span key={title}>{title}</span>;
                      })}
                    </span>
                  )}
                  <button type="button" onClick={() => onSelectRun(r.id)} className="ml-auto text-accent-text hover:underline">Open run</button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A send target in words. */
function sendLabel(ws: ReturnType<typeof useWorkspace>, target: string): string {
  if (target === 'workspace') return `${ws.workspace.name} chat`;
  const id = target.slice(5);
  if (target.startsWith('team_')) return `${ws.teamById.get(id)?.name ?? 'A project'} chat`;
  return ws.memberById.get(id)?.displayName ?? 'Someone';
}

/** Tick the chats that should get each run's report. The owner can't message themself, so they are not listed. */
function SendToField({ teamId, ownerId, value, onChange }: { teamId: string; ownerId: string; value: string[]; onChange: (next: string[]) => void }) {
  const ws = useWorkspace();
  const groups: [string, string[]][] = [
    ['Group chats', ['workspace', ...ws.teams.filter((t) => canAccessChat(teamChatId(t.id), ws.me, t)).map((t) => `team_${t.id}`)]],
    ['Direct message', ws.members.filter((m) => !m.deactivated && m.userId !== ownerId).sort((a, b) => a.displayName.localeCompare(b.displayName)).map((m) => `user_${m.userId}`)],
  ];
  const full = value.length >= MAX_SEND_TO;
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">Send the report to (optional)</legend>
      <div className="max-h-40 overflow-y-auto rounded-md border border-border px-2 py-1.5">
        {groups.filter(([, targets]) => targets.length).map(([title, targets]) => (
          <div key={title}>
            <p className="py-0.5 text-xs text-fg-subtle">{title}</p>
            {targets.map((t) => (
              <label key={t} className="flex items-center gap-2 py-0.5 text-sm">
                <input type="checkbox" checked={value.includes(t)} disabled={full && !value.includes(t)}
                  onChange={(e) => onChange(e.target.checked ? [...value, t] : value.filter((x) => x !== t))} />
                {sendLabel(ws, t)}
              </label>
            ))}
          </div>
        ))}
      </div>
      <p className="mt-1 text-xs text-fg-subtle">
        Each run posts its report there, or says that it failed.
        {ws.teamById.get(teamId)?.private && ' This project is private: everyone in the chats you tick will read the report.'}
      </p>
    </fieldset>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex gap-2"><dt className="w-20 shrink-0 text-fg-subtle">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>;
}

function WorkflowDialog({ teamId, workflow, onClose }: { teamId: string; workflow: Workflow | null; onClose: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(workflow?.name ?? '');
  const [task, setTask] = useState(workflow?.task ?? '');
  const [schedule, setSchedule] = useState(workflow?.schedule ?? '');
  const [allowCommands, setAllowCommands] = useState(workflow?.allowCommands ?? false);
  // A saved secret shows its name only; leaving its value empty keeps it.
  const [secrets, setSecrets] = useState<{ name: string; value: string; saved: boolean }[]>((workflow?.secretNames ?? []).map((name) => ({ name, value: '', saved: true })));
  const [packages, setPackages] = useState((workflow?.packages ?? []).join('\n'));
  const [sendTo, setSendTo] = useState(workflow?.sendTo ?? []);
  const [busy, setBusy] = useState(false);
  const [opened] = useState(Date.now);

  const parsed = useMemo(() => (schedule.trim() ? parseSchedule(schedule) : null), [schedule]);
  const upcoming = useMemo(() => {
    if (!parsed || 'error' in parsed) return [];
    const out: number[] = [];
    for (let t = opened; out.length < 3;) { const n = nextCronRun(parsed.cron, t); if (n === null) break; out.push(n); t = n; }
    return out;
  }, [parsed, opened]);
  const packageList = packages.split('\n').map((p) => p.trim()).filter(Boolean);
  const badPackage = allowCommands ? packageList.find((p) => 'error' in parsePackage(p)) : undefined;
  const usedSecrets = allowCommands ? secrets.filter((x) => x.name || x.value) : [];
  const secretProblem = usedSecrets.find((x) => !SECRET_NAME.test(x.name)) ? 'Fix a secret’s name'
    : usedSecrets.some((x, i) => usedSecrets.findIndex((y) => y.name === x.name) !== i) ? 'Each secret needs its own name'
    : usedSecrets.find((x) => !x.saved && !x.value) ? 'Give each secret a value' : null;
  const problem = !name.trim() ? 'Give it a name' : task.trim().length < 10 ? 'Describe the task in a sentence or more' : parsed && 'error' in parsed ? 'Fix the schedule'
    : badPackage ? 'Fix a package' : secretProblem;

  const close = onClose;

  async function save() {
    if (problem) return;
    setBusy(true);
    const body = { name, task, schedule, allowCommands, secrets: usedSecrets.map(({ name, value }) => ({ name, value })), packages: allowCommands ? packageList : [], sendTo };
    try {
      // A new workflow is checked in the background: the card on the page shows how it is going.
      if (workflow) await workflowCall({ action: 'update', workspaceId: ws.workspace.id, workflowId: workflow.id, workflow: body });
      else await workflowCall({ action: 'create', workspaceId: ws.workspace.id, teamId, workflow: { ...body, enabled: true } });
      toast.success(!workflow || workflow.test === 'failed' ? 'Checking the task…' : 'Workflow saved');
      onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={workflow ? 'Workflow settings' : 'New workflow'} className="max-w-[560px]">
      <form className="space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset className="space-y-4">
          <Field label="Name"><input className={inputCls} value={name} maxLength={80} autoFocus placeholder="Weekly overdue check" onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Task" hint="Explain the whole job. The agent sees this project’s issues, and what it writes is saved on the Documents page.">
            <textarea className={cn(inputCls, 'h-36 resize-y py-2 leading-snug')} value={task} maxLength={MAX_TASK_LENGTH} placeholder="List every overdue issue, who owns it and how late it is. Point out anything that looks stuck and suggest what to do first."
              onChange={(e) => setTask(e.target.value)} />
          </Field>
          <Field label="Schedule (optional)" hint="Leave empty to run it only by hand.">
            <input className={cn(inputCls, parsed && 'error' in parsed && 'border-danger')} value={schedule} placeholder="every weekday at 9am" aria-invalid={!!parsed && 'error' in parsed} onChange={(e) => setSchedule(e.target.value)} />
          </Field>
          <p className="-mt-2 text-xs text-fg-subtle" aria-live="polite">
            {!parsed ? 'No schedule: you run it with the Run now button.'
              : 'error' in parsed ? parsed.error
              : `${parsed.label}. Next: ${upcoming.map(whenText).join(' · ') || 'never'}. Uses this PC’s clock.`}
          </p>
          <SendToField teamId={teamId} ownerId={workflow?.createdBy ?? ws.me.userId} value={sendTo} onChange={setSendTo} />
          <label className="flex items-start gap-2 text-base">
            <input type="checkbox" className="mt-1" checked={allowCommands} onChange={(e) => setAllowCommands(e.target.checked)} />
            <span>Let the agent run commands<span className="block text-xs text-fg-subtle">Needed to query a database or call a tool. It then works unattended with your PC’s access, so leave it off unless the task needs it.</span></span>
          </label>
          {allowCommands && (
            <>
              <Field label="Secrets (optional)" hint="Keys the task needs, such as a database key. Each is given to the agent as an environment variable, kept encrypted, never shown again, and removed from anything the agent writes.">
                <div className="space-y-1.5">
                  {secrets.map((x, i) => (
                    <div key={i} className="grid grid-cols-[11rem_minmax(0,1fr)_auto] items-center gap-1.5">
                      <input className={cn(inputCls, 'font-mono text-xs')} value={x.name} readOnly={x.saved} placeholder="SUPABASE_KEY" aria-label="Secret name" maxLength={64}
                        onChange={(e) => setSecrets((l) => l.map((y, j) => (j === i ? { ...y, name: e.target.value.toUpperCase() } : y)))} />
                      <input className={inputCls} type="password" autoComplete="off" value={x.value} aria-label={`Value of ${x.name || 'secret'}`} maxLength={4000}
                        placeholder={x.saved ? 'Saved. Leave empty to keep it' : 'Value'} onChange={(e) => setSecrets((l) => l.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)))} />
                      <Button type="button" variant="ghost" aria-label={`Remove ${x.name || 'secret'}`} onClick={() => setSecrets((l) => l.filter((_, j) => j !== i))}><Trash2 size={13} /></Button>
                    </div>
                  ))}
                  {secrets.length < MAX_SECRETS && <Button type="button" onClick={() => setSecrets((l) => [...l, { name: '', value: '', saved: false }])}><Plus size={13} />Add a secret</Button>}
                </div>
              </Field>
              <Field label="Packages (optional)" hint={`One per line: npm:name or pip:name, with a version if you like (up to ${MAX_PACKAGES}). They are installed for this workflow only, on whichever PC runs it, the first time they are needed.`}>
                <textarea className={cn(inputCls, 'h-16 resize-y py-1.5 font-mono text-xs')} value={packages} aria-invalid={!!badPackage} placeholder={'npm:@supabase/supabase-js\npip:requests==2.31.0'} onChange={(e) => setPackages(e.target.value)} />
              </Field>
              {badPackage && <p role="alert" className="-mt-2 text-xs text-danger">{(parsePackage(badPackage) as { error: string }).error}</p>}
            </>
          )}
        </fieldset>

        {(!workflow || workflow.test === 'failed') && <p className="text-xs text-fg-subtle">Before it is created, the task runs once to check it works. This uses your Claude Code sign-in on this PC.</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          {problem && <span className="mr-auto text-sm text-fg-subtle">{problem}</span>}
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !!problem}>{workflow ? (workflow.test === 'failed' ? 'Save and check again' : 'Save') : 'Test and create'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
