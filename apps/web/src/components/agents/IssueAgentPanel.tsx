import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { MessageSquare, Play, Square, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { AGENT_KINDS, AGENT_LABEL, isActiveRunStatus, PREVIEW_REQUEST, projectRepo, type AgentKind, type AgentRun, type Issue } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall, useAgentRepos, useAutoStart, useIssueRuns } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { useProviders } from '@/stores/providers';
import { Button } from '@/components/ui/Button';
import { RunRow, RunStatusBadge } from './AgentBits';
import { PullRequestPanel } from './PullRequestPanel';
import { connectThisPc } from './StartTaskDialog';

/** Starting, watching and canceling agent runs on an issue. The agent works from the title and description. */
export function IssueAgentPanel({ issue, onChat }: { issue: Issue; onChat: (runId: string) => void }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const pref = useAutoStart(ws);
  const runs = useIssueRuns(ws, issue);
  const [busy, setBusy] = useState<null | 'start' | 'cancel'>(null);
  const [picked, setPicked] = useState<AgentKind | null>(null);
  const selected = useProviders((s) => s.data?.selected ?? s.data?.priority?.[0] ?? null);
  const loadProviders = useProviders((s) => s.load);
  useEffect(() => { void loadProviders(); }, [loadProviders]);

  const active = runs.data.find((r) => isActiveRunStatus(r.status)) ?? null;
  const canRun = ws.can('agents.run');

  if (repos.loading) return null;
  // Nothing to offer until an admin has set up a repository — and no fake buttons meanwhile.
  if (!repos.data.length && !runs.data.length) {
    return ws.can('agents.manage') ? (
      <section className="mt-6 flex items-center gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-fg-muted" aria-label="Brainiac">
        <BrainiacAgentIcon size={16} className="shrink-0 text-fg-subtle" />
        <span>Hand issues to coding agents on your team’s devices.</span>
        <Link to={`/${ws.workspace.id}/team/${issue.teamId}/settings`} className="ml-auto shrink-0 text-accent-text hover:underline">Choose a repository</Link>
      </section>
    ) : null;
  }

  const repo = projectRepo(repos.data, issue.teamId);
  // The agent the next run uses: chosen here, else the one in use on this PC, else priority #1, else the project's.
  const agent = picked ?? selected ?? pref.data?.priority?.[0] ?? ws.me.aiAgent ?? repo?.agent ?? 'claude';
  // Assigned to other people only: theirs to start.
  const theirs = issue.assigneeIds.length > 0 && !issue.assigneeIds.includes(ws.me.userId);
  const whyNot = theirs ? `Only ${issue.assigneeIds.map((id) => ws.memberById.get(id)?.displayName ?? 'the assignee').join(', ')} can start an agent on this`
    : !repo ? 'Choose this project’s code in its settings' : null;
  const start = async () => {
    setBusy('start');
    try {
      // The desktop app runs it on this PC; a browser hands it to any free device.
      if (desktop) {
        await connectThisPc(ws.workspace.id, ws.me.userId);
        await agentCall({ action: 'startTask', workspaceId: ws.workspace.id, issueId: issue.id, fromStatusId: issue.statusId, agent });
      } else {
        await agentCall({ action: 'startRun', workspaceId: ws.workspace.id, issueId: issue.id, agent });
      }
      toast.success('Brainiac is on it');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const cancel = async (run: AgentRun) => {
    if (!confirm(`Cancel the agent run on ${run.deviceName ?? 'its device'}? Work already pushed stays on ${run.branch}.`)) return;
    setBusy('cancel');
    try {
      await agentCall({ action: 'cancelRun', workspaceId: ws.workspace.id, runId: run.id });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const latest = runs.data[0];
  // Same rule as the chat header: a finished run can be previewed, even after its pull request is merged.
  const canPreview = !!latest && !!latest.chat && latest.status === 'review' && canRun
    && (latest.runAsUserId === ws.me.userId || ws.can('members.manage'));
  const preview = async (run: AgentRun) => {
    setBusy('start');
    try {
      await agentCall({ action: 'sendMessage', workspaceId: ws.workspace.id, runId: run.id, text: PREVIEW_REQUEST });
      onChat(run.id);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="mt-6 rounded-lg border border-border bg-elevated" aria-labelledby="agent-heading">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <h2 className="flex items-center gap-2 text-sm font-medium" id="agent-heading"><BrainiacAgentIcon size={15} className="text-fg-muted" />Brainiac</h2>
        {active && <RunStatusBadge status={active.status} />}
        <div className="ml-auto flex items-center gap-1">
          {active && canRun && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => cancel(active)}><Square size={12} />Cancel run</Button>}
          {!active && canRun && (
            <>
              <select aria-label="Agent for this run" className="h-7 rounded-md border border-border bg-bg px-1.5 text-xs" value={agent} disabled={busy !== null}
                onChange={(e) => setPicked(e.target.value as AgentKind)}>
                {AGENT_KINDS.map((k) => <option key={k} value={k}>{AGENT_LABEL[k]}</option>)}
              </select>
              <Button size="sm" variant="primary" disabled={!!whyNot || busy !== null} onClick={start} title={whyNot ?? 'Start a coding agent on this task'}>
                <Play size={12} />{busy === 'start' ? 'Starting…' : runs.data.length ? 'Run again' : 'Start Brainiac'}
              </Button>
            </>
          )}
        </div>
      </div>

      {!active && canRun && whyNot && <p className="border-t border-border px-3 py-1.5 text-xs text-fg-muted">{whyNot}</p>}

      {runs.data[0]?.status === 'failed' && (
        <div className="border-t border-border bg-danger/10 px-3 py-2" role="alert">
          <p className="flex items-center gap-2 text-sm font-medium text-danger"><TriangleAlert size={14} />Brainiac could not finish</p>
          {runs.data[0].error && <p className="mt-1 max-h-32 overflow-y-auto text-xs break-words whitespace-pre-wrap text-fg-muted">{runs.data[0].error}</p>}
        </div>
      )}

      {runs.data[0]?.pr?.build === 'failing' && (
        <p className="flex items-center gap-2 border-t border-border bg-danger/10 px-3 py-2 text-sm font-medium text-danger" role="alert">
          <TriangleAlert size={14} />The build on {runs.data[0].pr.base} failed after this was merged
        </p>
      )}

      {runs.data[0] && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
          <Button size="sm" onClick={() => onChat(runs.data[0]!.id)}>
            <MessageSquare size={13} />{runs.data[0].waiting ? 'Brainiac has a question. Answer it' : 'Chat with Brainiac'}
          </Button>
          {canPreview && (
            <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void preview(runs.data[0]!)}>
              <Play size={12} />Preview
            </Button>
          )}
        </div>
      )}

      {!active && runs.data[0]?.status === 'review' && <PullRequestPanel key={runs.data[0].id} issue={issue} run={runs.data[0]} />}

      {runs.data.length > 0 && (
        <ul className="space-y-2 border-t border-border p-3" aria-label="Brainiac runs">
          {runs.data.map((r) => <RunRow key={r.id} ws={ws} run={r} />)}
        </ul>
      )}
    </section>
  );
}
