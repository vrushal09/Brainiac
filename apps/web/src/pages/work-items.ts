import { isActiveRunStatus, type AgentRun, type Issue } from '@yg/domain';

export type WorkTab = 'active' | 'review' | 'done';
export interface WorkItem { key: string; identifier: string; title: string; userIds: string[]; at: number; run?: AgentRun }

/** One row per task: its latest agent run, or the task itself while someone has it in progress. */
export function workItems(
  runs: readonly AgentRun[], issues: readonly Issue[], filter: { teamId?: string; userId?: string },
): Record<WorkTab, WorkItem[]> {
  const latest = new Map<string, AgentRun>();
  for (const run of runs) if ((latest.get(run.issueId)?.createdAt ?? -1) < run.createdAt) latest.set(run.issueId, run);
  const byId = new Map(issues.map((i) => [i.id, i]));
  const out: Record<WorkTab, WorkItem[]> = { active: [], review: [], done: [] };
  const add = (tab: WorkTab, teamId: string, item: WorkItem) => {
    if (filter.teamId && teamId !== filter.teamId) return;
    if (filter.userId && !item.userIds.includes(filter.userId)) return;
    out[tab].push(item);
  };

  for (const run of latest.values()) {
    const issue = byId.get(run.issueId);
    const closed = issue?.statusCategory === 'completed' || issue?.statusCategory === 'canceled' || (!!run.pr && run.pr.state !== 'open');
    const tab: WorkTab = isActiveRunStatus(run.status) ? 'active' : run.status === 'review' && !closed ? 'review' : 'done';
    add(tab, run.teamId, {
      key: run.id, identifier: run.identifier, title: issue?.title ?? run.issueTitle,
      userIds: [...new Set([run.runAsUserId, ...(issue?.assigneeIds ?? [])])], at: run.updatedAt, run,
    });
  }
  for (const issue of issues) {
    if (issue.statusCategory !== 'started' || issue.draft) continue;
    const run = latest.get(issue.id);
    // Its run already has a row, unless that run is over and a person is still on the task.
    if (run && run.status !== 'failed' && run.status !== 'canceled') continue;
    add('active', issue.teamId, { key: issue.id, identifier: issue.identifier, title: issue.title, userIds: issue.assigneeIds ?? [], at: issue.updatedAt });
  }
  // Questions first, then the newest.
  for (const list of Object.values(out)) list.sort((a, b) => Number(!!b.run?.waiting) - Number(!!a.run?.waiting) || b.at - a.at);
  return out;
}
