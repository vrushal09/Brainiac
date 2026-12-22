import {
  AGENT_LABEL,
  isActiveRunStatus,
  parseSchedule,
  type AgentRun,
  type Workflow as YgWorkflow,
} from '@yg/domain';
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Eye,
  GitBranch,
  Loader2,
  MessageSquare,
} from 'lucide-react';
import Markdown from 'react-markdown';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import {
  CardSkeletonList,
  MobileAvatar,
  MobileBottomSheet,
  MobileEmpty,
  ProjectBadge,
  RunStatusPill,
} from '@/components/MobilePrimitives';
import {
  useMobileAgentRuns,
  useMobileWorkflowRuns,
  useMobileWorkflows,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { cn, formatDateTime, timeAgo } from '@/lib/utils';

type AutoSegment = 'active' | 'waiting' | 'review' | 'done' | 'workflows';

export function AutomationsScreen() {
  const ws = useMobileWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const runs = useMobileAgentRuns(ws);
  const workflows = useMobileWorkflows(ws);

  const [segment, setSegment] = useState<AutoSegment>('active');
  const [mineOnly, setMineOnly] = useState(false);
  const [selectedWf, setSelectedWf] = useState<YgWorkflow | null>(null);

  // Deep link support from push notification (`?issue=...`)
  const jumpIssueId = params.get('issue');
  useEffect(() => {
    if (!jumpIssueId || runs.loading) return;
    const match = runs.data.find((r) => r.issueId === jumpIssueId);
    if (match) {
      setParams({}, { replace: true });
      navigate(`/${ws.workspace.id}/automations/run/${match.id}`, { replace: true });
    }
  }, [jumpIssueId, runs.loading, runs.data, navigate, setParams, ws.workspace.id]);

  const scopedRuns = useMemo(() => {
    if (!mineOnly) return runs.data;
    return runs.data.filter(
      (r) => r.runAsUserId === ws.me.userId || r.requestedBy === ws.me.userId,
    );
  }, [runs.data, mineOnly, ws.me.userId]);

  const buckets = useMemo(() => {
    const active: AgentRun[] = [];
    const waiting: AgentRun[] = [];
    const review: AgentRun[] = [];
    const done: AgentRun[] = [];

    for (const r of scopedRuns) {
      if (r.waiting) waiting.push(r);
      else if (isActiveRunStatus(r.status)) active.push(r);
      else if (r.status === 'review' && r.pr?.state !== 'merged') review.push(r);
      else done.push(r);
    }
    return { active, waiting, review, done };
  }, [scopedRuns]);

  // Auto-select waiting tab if something urgently needs an answer and active is empty
  useEffect(() => {
    if (buckets.active.length === 0 && buckets.waiting.length > 0 && segment === 'active') {
      setSegment('waiting');
    }
  }, [buckets.active.length, buckets.waiting.length, segment]);

  const segments: {
    id: AutoSegment;
    label: string;
    count: number;
    urgent?: boolean;
  }[] = [
    { id: 'active', label: 'Active', count: buckets.active.length },
    {
      id: 'waiting',
      label: 'Needs Input',
      count: buckets.waiting.length,
      urgent: buckets.waiting.length > 0,
    },
    { id: 'review', label: 'In Review', count: buckets.review.length },
    { id: 'done', label: 'Finished', count: buckets.done.length },
    { id: 'workflows', label: 'Schedules', count: workflows.data.length },
  ];

  const currentList =
    segment === 'workflows' ? [] : buckets[segment];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Segment Strip */}
      <div className="shrink-0 border-b border-border bg-panel px-4 pt-2.5 pb-3 space-y-2.5">
        <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
          {segments.map((s) => {
            const active = segment === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  void haptic('light');
                  setSegment(s.id);
                }}
                className={cn(
                  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition',
                  active
                    ? 'bg-accent text-accent-fg shadow-2xs'
                    : 'border border-border bg-bg-subtle text-fg-muted',
                )}
              >
                {s.label}
                {s.count > 0 && (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums',
                      active
                        ? 'bg-black/15 text-accent-fg'
                        : s.urgent
                          ? 'bg-warning text-black'
                          : 'bg-hover text-fg-muted',
                    )}
                  >
                    {s.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {segment !== 'workflows' && (
          <div className="flex items-center justify-between text-xs">
            <span className="text-fg-subtle">
              Tap any automation to inspect steps & chat live with PC
            </span>
            <button
              type="button"
              onClick={() => setMineOnly((v) => !v)}
              className={cn(
                'shrink-0 rounded-full px-2.5 py-1 font-semibold transition',
                mineOnly ? 'bg-accent-soft text-accent-text' : 'bg-hover text-fg-muted',
              )}
            >
              {mineOnly ? 'My tasks' : 'Everyone'}
            </button>
          </div>
        )}
      </div>

      {/* Main Feed */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        {segment === 'workflows' ? (
          workflows.loading ? (
            <CardSkeletonList count={3} />
          ) : workflows.data.length === 0 ? (
            <MobileEmpty
              icon={<CalendarClock size={22} />}
              title="No scheduled workflows"
              body="Scheduled cron workflows set up on Brainiac PC appear here with their live run reports."
            />
          ) : (
            <div className="space-y-3">
              {workflows.data.map((wf) => {
                const team = ws.teamById.get(wf.teamId);
                const parsed = parseSchedule(wf.schedule);
                const scheduleText = 'label' in parsed ? parsed.label : wf.schedule || 'Manual';
                return (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => {
                      void haptic('light');
                      setSelectedWf(wf);
                    }}
                    className="block w-full rounded-2xl border border-border bg-elevated p-4 text-left shadow-2xs active:scale-[0.99]"
                  >
                    <div className="flex items-start gap-3">
                      {team ? (
                        <ProjectBadge project={team} size={36} />
                      ) : (
                        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                          <CalendarClock size={18} />
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="truncate text-base font-bold text-fg">{wf.name}</h3>
                          <span
                            className={cn(
                              'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                              wf.runningSince
                                ? 'bg-accent-soft text-accent-text'
                                : wf.lastStatus === 'error'
                                  ? 'bg-danger/15 text-danger'
                                  : wf.enabled && wf.cron
                                    ? 'bg-success/15 text-success'
                                    : 'bg-hover text-fg-muted',
                            )}
                          >
                            {wf.runningSince
                              ? 'Running…'
                              : wf.lastStatus === 'error'
                                ? 'Last failed'
                                : wf.enabled && wf.cron
                                  ? 'Active'
                                  : 'Manual / Paused'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-fg-muted">
                          {team ? `${team.name} · ` : ''}
                          {scheduleText}
                        </p>
                        <p className="mt-2 line-clamp-2 text-xs text-fg-subtle">{wf.task}</p>
                        <div className="mt-2.5 flex items-center justify-between text-[11px] text-fg-subtle">
                          <span>
                            {wf.lastRunAt ? `Last run ${timeAgo(wf.lastRunAt)}` : 'Not run yet'}
                          </span>
                          {wf.nextRunAt && wf.enabled && (
                            <span>Next: {formatDateTime(wf.nextRunAt)}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )
        ) : runs.loading ? (
          <CardSkeletonList count={4} />
        ) : currentList.length === 0 ? (
          <MobileEmpty
            icon={
              segment === 'waiting' ? (
                <AlertTriangle size={22} />
              ) : segment === 'review' ? (
                <Eye size={22} />
              ) : segment === 'done' ? (
                <CheckCircle2 size={22} />
              ) : (
                <Loader2 size={22} />
              )
            }
            title={
              segment === 'active'
                ? 'No tasks running right now'
                : segment === 'waiting'
                  ? 'No agents waiting for input'
                  : segment === 'review'
                    ? 'Nothing waiting for review'
                    : 'No finished runs yet'
            }
            body={
              segment === 'active'
                ? 'When a task starts on Brainiac PC, it streams live here and sends a push alert to your phone.'
                : 'Select another tab above to check recent automations or cron schedules.'
            }
          />
        ) : (
          <div className="space-y-3">
            {currentList.map((run) => {
              const team = ws.teamById.get(run.teamId);
              const dev = ws.memberById.get(run.runAsUserId);
              return (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => {
                    void haptic('light');
                    navigate(`/${ws.workspace.id}/automations/run/${run.id}`);
                  }}
                  className={cn(
                    'block w-full rounded-2xl border bg-elevated p-4 text-left shadow-2xs transition active:scale-[0.985]',
                    run.waiting ? 'border-warning/50' : 'border-border',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {team && <ProjectBadge project={team} size={22} />}
                      <span className="font-mono text-xs font-semibold text-fg-subtle">
                        {run.identifier}
                      </span>
                      <span className="truncate text-xs text-fg-muted">{run.repoName}</span>
                    </div>
                    <RunStatusPill status={run.status} waiting={run.waiting} />
                  </div>

                  <h3 className="mt-2 line-clamp-2 text-base leading-snug font-bold text-fg">
                    {run.issueTitle}
                  </h3>

                  {run.summary && (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-fg-muted">
                      {run.summary}
                    </p>
                  )}
                  {run.error && (
                    <p className="mt-1.5 line-clamp-2 text-xs font-medium text-danger">
                      {run.error}
                    </p>
                  )}

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-fg-muted">
                    <div className="flex min-w-0 items-center gap-2">
                      {dev ? (
                        <MobileAvatar
                          id={dev.userId}
                          name={dev.displayName}
                          photoURL={dev.photoURL}
                          size={20}
                        />
                      ) : (
                        <Bot size={16} className="text-accent-text" />
                      )}
                      <span className="truncate">
                        {AGENT_LABEL[run.agent] ?? run.agent}
                        {run.deviceName ? ` · ${run.deviceName}` : ''}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 text-fg-subtle">
                      {run.chat && (
                        <span className="inline-flex items-center gap-1 text-accent-text font-medium">
                          <MessageSquare size={12} /> Chat
                        </span>
                      )}
                      <span>{timeAgo(run.updatedAt)}</span>
                      <ChevronRight size={15} />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <WorkflowDetailSheet
        workflow={selectedWf}
        onClose={() => setSelectedWf(null)}
        onOpenReport={(docId) => {
          setSelectedWf(null);
          navigate(`/${ws.workspace.id}/reports/${docId}`);
        }}
      />
    </div>
  );
}

function WorkflowDetailSheet({
  workflow,
  onClose,
  onOpenReport,
}: {
  workflow: YgWorkflow | null;
  onClose: () => void;
  onOpenReport: (docId: string) => void;
}) {
  const ws = useMobileWorkspace();
  const runs = useMobileWorkflowRuns(ws.workspace.id, workflow?.id ?? null);

  if (!workflow) return null;
  const team = ws.teamById.get(workflow.teamId);
  const parsed = parseSchedule(workflow.schedule);
  const scheduleText = 'label' in parsed ? parsed.label : workflow.schedule || 'Manual only';

  return (
    <MobileBottomSheet
      open={Boolean(workflow)}
      onOpenChange={(o) => !o && onClose()}
      title={workflow.name}
      tall
    >
      <div className="space-y-4 px-4 pt-2 pb-6">
        <div className="flex items-start gap-3">
          {team && <ProjectBadge project={team} size={36} />}
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-fg">{workflow.name}</h2>
            <p className="text-xs text-fg-muted">
              {team ? `${team.name} · ` : ''}
              {scheduleText}
            </p>
          </div>
        </div>

        {workflow.documentId && (
          <button
            type="button"
            onClick={() => onOpenReport(workflow.documentId!)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-accent text-sm font-semibold text-accent-fg active:scale-[0.98]"
          >
            Open Latest Markdown Report
          </button>
        )}

        <div className="rounded-2xl border border-border bg-bg-subtle p-3.5 space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-fg-subtle">Status</span>
            <span className="font-semibold text-fg">
              {workflow.runningSince ? 'Running on PC' : workflow.enabled ? 'Enabled' : 'Paused'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-fg-subtle">Last run</span>
            <span className="text-fg">{formatDateTime(workflow.lastRunAt)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-fg-subtle">Next run</span>
            <span className="text-fg">
              {workflow.enabled && workflow.nextRunAt ? formatDateTime(workflow.nextRunAt) : '—'}
            </span>
          </div>
        </div>

        <section>
          <h3 className="mb-1.5 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
            Task Prompt
          </h3>
          <p className="selectable rounded-2xl border border-border bg-elevated p-3.5 text-sm whitespace-pre-wrap text-fg">
            {workflow.task}
          </p>
        </section>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold tracking-wider text-fg-subtle uppercase">
            Recent Runs ({runs.data.length})
          </h3>
          {runs.data.length === 0 ? (
            <p className="text-sm text-fg-subtle">No recorded runs in the last 30 days.</p>
          ) : (
            runs.data.map((r) => (
              <details
                key={r.id}
                className="group rounded-2xl border border-border bg-elevated p-3.5"
              >
                <summary className="flex list-none items-center justify-between gap-2 text-sm font-medium">
                  <span className="flex items-center gap-2">
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        r.status === 'ok' ? 'bg-success' : 'bg-danger',
                      )}
                    />
                    {formatDateTime(r.at)}
                  </span>
                  <span className="text-xs text-fg-subtle">
                    {Math.max(1, Math.round(r.durationMs / 1000))}s
                  </span>
                </summary>
                <div className="mt-3 border-t border-border pt-2.5 text-xs">
                  {r.error ? (
                    <p className="text-danger whitespace-pre-wrap">{r.error}</p>
                  ) : r.output ? (
                    <div className="prose-yg text-sm">
                      <Markdown remarkPlugins={[remarkGfm]}>{r.output}</Markdown>
                    </div>
                  ) : (
                    <p className="text-fg-muted">{r.summary || 'Completed.'}</p>
                  )}
                </div>
              </details>
            ))
          )}
        </section>
      </div>
    </MobileBottomSheet>
  );
}

export { GitBranch };
