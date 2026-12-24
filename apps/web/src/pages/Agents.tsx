import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AGENT_RUN_STATUS_LABEL, AGENT_RUN_STATUSES, isActiveRunStatus, type AgentRun, type AgentRunStatus } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { Approvals } from '@/components/agents/Approvals';
import { agentCall, useWorkspaceRuns } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { EmptyState, ListSkeleton } from '@/components/ui/misc';
import { RunRow } from '@/components/agents/AgentBits';

/** Agent runs across the workspace. */
export function AgentsPage() {
  const ws = useWorkspace();
  const runs = useWorkspaceRuns(ws);
  const [status, setStatus] = useState<AgentRunStatus | 'active' | 'all'>('all');
  const shown = useMemo(() => runs.data.filter((r) => status === 'all' || (status === 'active' ? isActiveRunStatus(r.status) : r.status === status)), [runs.data, status]);
  const cancel = async (run: AgentRun) => {
    if (!confirm(`Cancel ${run.identifier} on ${run.deviceName ?? 'its device'}?`)) return;
    try { await agentCall({ action: 'cancelRun', workspaceId: ws.workspace.id, runId: run.id }); } catch (e) { toast.error(errorMessage(e)); }
  };
  const chip = (active: boolean) => cn('h-7 rounded-md px-2.5 text-sm', active ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <BrainiacAgentIcon size={15} className="text-fg-muted" /><h1 className="text-sm font-medium">Brainiac runs</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-5 px-6 py-5">
          <Approvals />
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
            <button className={chip(status === 'all')} onClick={() => setStatus('all')}>All</button>
            <button className={chip(status === 'active')} onClick={() => setStatus('active')}>In progress</button>
            {AGENT_RUN_STATUSES.filter((s) => s !== 'starting').map((s) => <button key={s} className={chip(status === s)} onClick={() => setStatus(s)}>{AGENT_RUN_STATUS_LABEL[s]}</button>)}
          </div>
          {runs.loading ? <ListSkeleton rows={5} /> : shown.length === 0 ? (
            <EmptyState icon={<BrainiacAgentIcon size={24} />} title={runs.data.length ? 'No runs match' : 'No Brainiac runs yet'}
              body={runs.data.length ? undefined : 'Open an issue and start an agent.'} />
          ) : (
            <ul className="space-y-2">
              {shown.map((r) => (
                <RunRow key={r.id} ws={ws} run={r} showIssue
                  actions={isActiveRunStatus(r.status) && ws.can('agents.run') ? <Button size="sm" variant="ghost" onClick={() => cancel(r)}>Cancel</Button> : null} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
