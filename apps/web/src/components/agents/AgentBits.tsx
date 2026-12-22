import { useState } from 'react';
import { Link } from 'react-router';
import { ChevronDown, ChevronRight, ExternalLink, GitPullRequest, Globe, MonitorSmartphone } from 'lucide-react';
import { AGENT_LABEL, AGENT_RUN_STATUS_LABEL, deviceOnline, type AgentRun, type AgentRunStatus, type Device } from '@yg/domain';
import type { WorkspaceData } from '@/data/workspace';
import { useRunEvents, useRunPrompt } from '@/data/agents';
import { cn, timeAgo } from '@/lib/utils';
import { Spinner } from '@/components/ui/misc';

const STATUS_CLS: Record<AgentRunStatus, string> = {
  queued: 'bg-hover text-fg-muted',
  starting: 'bg-accent-soft text-accent-text',
  running: 'bg-accent-soft text-accent-text',
  review: 'border border-success/50 text-success',
  failed: 'border border-danger/50 text-danger',
  canceled: 'bg-hover text-fg-subtle',
};

export function RunStatusBadge({ status }: { status: AgentRunStatus }) {
  const busy = status === 'starting' || status === 'running';
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-xs font-medium', STATUS_CLS[status])}>
      {busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-hidden />}
      {AGENT_RUN_STATUS_LABEL[status]}
    </span>
  );
}

export function DeviceStatus({ device, now = Date.now() }: { device: Pick<Device, 'lastSeenAt' | 'paused'>; now?: number }) {
  const online = deviceOnline(device, now);
  const label = device.paused ? 'Paused' : online ? 'Online' : device.lastSeenAt ? `Offline · seen ${timeAgo(device.lastSeenAt)}` : 'Never connected';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
      <span className={cn('h-2 w-2 rounded-full', device.paused ? 'bg-warning' : online ? 'bg-success' : 'bg-border-strong')} aria-hidden />
      {label}
    </span>
  );
}

/** Only https links are rendered (URLs come from devices and agents). */
const safe = (url: string | null) => (url && /^https:\/\//i.test(url) ? url : null);

export function RunLinks({ run }: { run: AgentRun }) {
  const pr = safe(run.prUrl);
  const preview = safe(run.previewUrl);
  const external = safe(run.externalUrl);
  if (!pr && !preview && !external) return null;
  const cls = 'inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs hover:border-border-strong hover:bg-hover';
  return (
    <div className="flex flex-wrap gap-1.5">
      {pr && <a href={pr} target="_blank" rel="noopener noreferrer" className={cls}><GitPullRequest size={12} />Pull request</a>}
      {preview && <a href={preview} target="_blank" rel="noopener noreferrer" className={cls}><Globe size={12} />Preview</a>}
      {external && <a href={external} target="_blank" rel="noopener noreferrer" className={cls}><ExternalLink size={12} />Workspace</a>}
    </div>
  );
}

export function RunRow({ ws, run, showIssue, actions }: { ws: WorkspaceData; run: AgentRun; showIssue?: boolean; actions?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const runAs = ws.memberById.get(run.runAsUserId)?.displayName ?? 'a developer';
  return (
    <li className="rounded-lg border border-border bg-elevated">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button onClick={() => setOpen((o) => !o)} className="rounded p-0.5 text-fg-subtle hover:bg-hover" aria-expanded={open} aria-label={open ? 'Hide run details' : 'Show run details'}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <RunStatusBadge status={run.status} />
        {showIssue && (
          <Link to={`/${ws.workspace.id}/issue/${run.identifier}`} className="min-w-0 truncate text-sm hover:underline">
            <span className="font-mono text-xs text-fg-subtle">{run.identifier}</span> {run.issueTitle}
          </Link>
        )}
        <span className="inline-flex min-w-0 items-center gap-1 text-xs text-fg-muted">
          <MonitorSmartphone size={12} className="shrink-0" />
          <span className="truncate">{run.deviceName ?? (run.candidateDeviceIds.length > 1 ? `any of ${run.candidateDeviceIds.length} devices` : 'waiting for device')}</span>
        </span>
        <span className="text-xs text-fg-subtle">{AGENT_LABEL[run.agent]} · for {runAs} · {timeAgo(run.createdAt)}</span>
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      <div className="space-y-2 px-3 pb-2 pl-9">
        <RunLinks run={run} />
        {run.error && <p className="whitespace-pre-wrap break-words text-xs text-danger">{run.error}</p>}
        {run.summary && <p className="whitespace-pre-wrap break-words text-sm text-fg-muted">{run.summary}</p>}
      </div>
      {open && <RunDetails ws={ws} run={run} />}
    </li>
  );
}

function RunDetails({ ws, run }: { ws: WorkspaceData; run: AgentRun }) {
  const events = useRunEvents(ws, run.id);
  const [showPrompt, setShowPrompt] = useState(false);
  const prompt = useRunPrompt(ws, showPrompt ? run.id : null);
  return (
    <div className="space-y-3 border-t border-border px-3 py-2 pl-9 text-xs">
      <dl className="grid grid-cols-[96px_1fr] gap-y-1 text-fg-muted">
        <dt className="text-fg-subtle">Repository</dt><dd>{run.repoName}</dd>
        <dt className="text-fg-subtle">Branch</dt><dd className="font-mono">{run.branch} ← {run.baseBranch}</dd>
        <dt className="text-fg-subtle">Requested</dt><dd>by {ws.memberById.get(run.requestedBy)?.displayName ?? (run.via === 'automation' ? 'an automation' : 'someone')} via {run.via}</dd>
        {run.attempt > 1 && <><dt className="text-fg-subtle">Attempt</dt><dd>{run.attempt}</dd></>}
      </dl>
      <ol className="space-y-1" aria-label="Run timeline">
        {events.loading && <Spinner />}
        {events.data.map((e) => (
          <li key={e.id} className="flex gap-2">
            <span className="w-16 shrink-0 text-fg-subtle">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            <span className={cn('min-w-0 break-words', e.kind === 'error' && 'text-danger')}>{e.kind === 'pr' ? 'Pull request: ' : e.kind === 'preview' ? 'Preview: ' : ''}{e.message}</span>
          </li>
        ))}
      </ol>
      <div>
        <button className="text-accent-text hover:underline" onClick={() => setShowPrompt((s) => !s)} aria-expanded={showPrompt}>
          {showPrompt ? 'Hide' : 'Show'} the prompt the agent received
        </button>
        {showPrompt && (prompt === null ? <Spinner className="ml-2" /> : (
          <pre tabIndex={0} aria-label="Agent prompt" className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-bg-subtle p-2 font-mono text-[11px] leading-relaxed">{prompt || 'Not available'}</pre>
        ))}
      </div>
    </div>
  );
}
