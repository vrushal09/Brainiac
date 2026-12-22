import { useWorkspaceRuns } from '@/data/agents';
import { seenKey, useSeen } from '@/data/seen';
import { useWorkspaceIssues } from '@/data/issues';
import { useWorkspace } from '@/data/workspace';
import { workItems } from '@/pages/work-items';

/** Running, blocked or reviewable tasks you have not looked at yet, beside the Automations link. */
export function WorkCount({ teamId }: { teamId?: string }) {
  const ws = useWorkspace();
  const runs = useWorkspaceRuns(ws);
  const issues = useWorkspaceIssues(ws);
  const { active, blocked, review } = workItems(runs.data, issues.data, { teamId, viewer: { userId: ws.me.userId, admin: ws.isAdmin } });
  const seen = useSeen((s) => s.keys);
  const count = [...active, ...blocked, ...review].filter((i) => !seen.has(seenKey(i))).length;
  if (!count) return null;
  return <span aria-label={`${count} new tasks`} className="ml-auto min-w-4 shrink-0 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-accent-fg">{count}</span>;
}
