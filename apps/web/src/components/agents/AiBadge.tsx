import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Issue } from '@brainiac/domain';
import { useIssueRuns, useWorkspaceRuns } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';

const AiIssuesContext = createContext<ReadonlySet<string>>(new Set());

/** Tells the issue rows and cards below which tasks an AI agent worked on (one live query for all of them). */
export function AiIssuesProvider({ children }: { children: ReactNode }) {
  const ws = useWorkspace();
  const runs = useWorkspaceRuns(ws);
  const ids = useMemo(
    () => new Set(runs.data.filter((r) => r.status !== 'queued' && r.status !== 'canceled').map((r) => r.issueId)),
    [runs.data],
  );
  return <AiIssuesContext.Provider value={ids}>{children}</AiIssuesContext.Provider>;
}

function Icon({ size }: { size: number }) {
  return <span title="Done by Brainiac" aria-label="Done by Brainiac" role="img" className="inline-flex shrink-0 text-accent-text"><BrainiacAgentIcon size={size} /></span>;
}

/** A bot icon for a task an AI agent worked on; nothing for other tasks. Needs an AiIssuesProvider above it. */
export function AiBadge({ issueId, size = 13 }: { issueId: string; size?: number }) {
  return useContext(AiIssuesContext).has(issueId) ? <Icon size={size} /> : null;
}

/** The same icon for one issue, for places outside a list (the issue page). */
export function OwnAiBadge({ issue, size = 13 }: { issue: Pick<Issue, 'id' | 'teamId'>; size?: number }) {
  const ws = useWorkspace();
  const runs = useIssueRuns(ws, issue);
  return runs.data.some((r) => r.status !== 'queued' && r.status !== 'canceled') ? <Icon size={size} /> : null;
}
