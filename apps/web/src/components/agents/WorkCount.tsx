import { useWorkspaceRuns } from '@/data/agents';
import { useWorkspaceIssues } from '@/data/issues';
import { useWorkspace } from '@/data/workspace';
import { workItems } from '@/pages/work-items';

/** How many tasks are running or waiting for review, beside the Automations link. */
export function WorkCount({ teamId }: { teamId?: string }) {
  const ws = useWorkspace();
  const runs = useWorkspaceRuns(ws);
  const issues = useWorkspaceIssues(ws);
  const { active, review } = workItems(runs.data, issues.data, { teamId, viewer: { userId: ws.me.userId, admin: ws.isAdmin } });
  const count = active.length + review.length;
  if (!count) return null;
  return <span aria-label={`${count} tasks`} className="ml-auto min-w-4 shrink-0 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-accent-fg">{count}</span>;
}
