import { useState } from 'react';
import { Link } from 'react-router';
import { Bot, MessageSquare, Play, Square, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { isActiveRunStatus, PREVIEW_REQUEST, projectRepo, type AgentRun, type Issue } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall, useAgentRepos, useIssueRuns } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { useStartTask } from '@/stores/start-task';
import { Button } from '@/components/ui/Button';
import { RunRow, RunStatusBadge } from './AgentBits';
import { PullRequestPanel } from './PullRequestPanel';

/** Starting, watching and canceling agent runs on an issue. The agent works from the title and description. */
export function IssueAgentPanel({ issue, onChat }: { issue: Issue; onChat: (runId: string) => void }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const runs = useIssueRuns(ws, issue);
  const [busy, setBusy] = useState<null | 'start' | 'cancel'>(null);

  const active = runs.data.find((r) => isActiveRunStatus(r.status)) ?? null;
  const canRun = ws.can('agents.run');

  if (repos.loading) return null;
  // Nothing to offer until an admin has set up a repository — and no fake buttons meanwhile.
  if (!repos.data.length && !runs.data.length) {
    return ws.can('agents.manage') ? (
      <section className="mt-6 flex items-center gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-fg-muted" aria-label="Agent">
        <Bot size={16} className="shrink-0 text-fg-subtle" />
        <span>Hand issues to coding agents on your team’s devices.</span>
        <Link to={`/${ws.workspace.id}/team/${issue.teamId}/settings`} className="ml-auto shrink-0 text-accent-text hover:underline">Choose a repository</Link>
      </section>
    ) : null;
  }

  const repo = projectRepo(repos.data, issue.teamId);
  // Assigned to other people only: theirs to start.
  const theirs = issue.assigneeIds.length > 0 && !issue.assigneeIds.includes(ws.me.userId);
  const whyNot = theirs ? `Only ${issue.assigneeIds.map((id) => ws.memberById.get(id)?.displayName ?? 'the assignee').join(', ')} can start an agent on this`
    : !repo ? 'Choose this project’s code in its settings' : null;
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
        <h2 className="flex items-center gap-2 text-sm font-medium" id="agent-heading"><Bot size={15} className="text-fg-muted" />Agent</h2>
        {active && <RunStatusBadge status={active.status} />}
        <div className="ml-auto flex items-center gap-1">
          {active && canRun && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => cancel(active)}><Square size={12} />Cancel run</Button>}
          {!active && canRun && (
            <>
              <Button size="sm" variant="primary" disabled={!!whyNot || busy !== null} onClick={() => useStartTask.getState().offer(issue.id, issue.statusId)} title={whyNot ?? 'Choose an agent for this task'}>
                <Play size={12} />{runs.data.length ? 'Run again' : 'Assign to agent'}
              </Button>
            </>
          )}
        </div>
      </div>

      {!active && canRun && whyNot && <p className="border-t border-border px-3 py-1.5 text-xs text-fg-muted">{whyNot}</p>}

      {runs.data[0]?.status === 'failed' && (
        <div className="border-t border-border bg-danger/10 px-3 py-2" role="alert">
          <p className="flex items-center gap-2 text-sm font-medium text-danger"><TriangleAlert size={14} />The agent could not finish</p>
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
            <MessageSquare size={13} />{runs.data[0].waiting ? 'The agent has a question. Answer it' : 'Chat with the agent'}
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
        <ul className="space-y-2 border-t border-border p-3" aria-label="Agent runs">
          {runs.data.map((r) => <RunRow key={r.id} ws={ws} run={r} />)}
        </ul>
      )}
    </section>
  );
}
