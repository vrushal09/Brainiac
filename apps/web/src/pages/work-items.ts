import { isActiveRunStatus, type AgentRun, type Issue } from '@brainiac/domain';

export type WorkTab = 'active' | 'blocked' | 'review' | 'done';
export interface WorkItem { key: string; teamId: string; identifier: string; title: string; userIds: string[]; at: number; priority: number; labelIds: string[]; run?: AgentRun }

/** Who is looking: admins see every task's work; everyone else only the tasks they are on. */
export interface WorkViewer { userId: string; admin: boolean }

/** Whether the viewer may see (and open) the work on a task. A task can have several people on it. */
export function canSeeWork(viewer: WorkViewer | undefined, issue: Issue | undefined, run?: AgentRun): boolean {
  if (!viewer || viewer.admin) return true;
  const people = [...(issue?.assigneeIds ?? []), ...(run ? [run.runAsUserId, run.requestedBy] : [])];
  return people.includes(viewer.userId);
}

export interface WorkFilter {
  teamId?: string; userId?: string; priority?: number; labelId?: string;
  /** Only work touched at or after this time (epoch ms). */
  since?: number; viewer?: WorkViewer;
  /** Statuses that mean "in review": they share a category with "in progress", so they are told apart by id. */
  reviewStatusIds?: ReadonlySet<string>;
}

/** One row per task: its latest agent run, or the task itself while someone has it in progress. */
export function workItems(
  runs: readonly AgentRun[], issues: readonly Issue[], filter: WorkFilter,
): Record<WorkTab, WorkItem[]> {
  const latest = new Map<string, AgentRun>();
  for (const run of runs) if ((latest.get(run.issueId)?.createdAt ?? -1) < run.createdAt) latest.set(run.issueId, run);
  const byId = new Map(issues.map((i) => [i.id, i]));
  const out: Record<WorkTab, WorkItem[]> = { active: [], blocked: [], review: [], done: [] };
  const add = (tab: WorkTab, teamId: string, item: WorkItem) => {
    if (filter.teamId && teamId !== filter.teamId) return;
    if (filter.priority !== undefined && item.priority !== filter.priority) return;
    if (filter.labelId && !item.labelIds.includes(filter.labelId)) return;
    if (filter.since && item.at < filter.since) return;
    if (filter.userId && !item.userIds.includes(filter.userId)) return;
    out[tab].push(item);
  };

  for (const run of latest.values()) {
    const issue = byId.get(run.issueId);
    if (!canSeeWork(filter.viewer, issue, run)) continue;
    const closed = issue?.statusCategory === 'completed' || issue?.statusCategory === 'canceled' || (!!run.pr && run.pr.state !== 'open');
    // Waiting for an answer, or a task someone marked blocked, is not being worked on.
    const blocked = !closed && (issue?.statusCategory === 'blocked' || (isActiveRunStatus(run.status) && !!run.waiting));
    const tab: WorkTab = blocked ? 'blocked' : isActiveRunStatus(run.status) ? 'active' : run.status === 'review' && !closed ? 'review' : 'done';
    add(tab, run.teamId, {
      key: run.id, teamId: run.teamId, identifier: run.identifier, title: issue?.title ?? run.issueTitle,
      userIds: [...new Set([run.runAsUserId, ...(issue?.assigneeIds ?? [])])], at: run.updatedAt, priority: issue?.priority ?? 0, labelIds: issue?.labelIds ?? [], run,
    });
  }
  for (const issue of issues) {
    if (issue.statusCategory !== 'started' || issue.draft || !canSeeWork(filter.viewer, issue)) continue;
    const run = latest.get(issue.id);
    // Its run already has a row, unless that run is over and a person is still on the task.
    if (run && run.status !== 'failed' && run.status !== 'canceled') continue;
    add(filter.reviewStatusIds?.has(issue.statusId) ? 'review' : 'active', issue.teamId, { key: issue.id, teamId: issue.teamId, identifier: issue.identifier, title: issue.title, userIds: issue.assigneeIds ?? [], at: issue.updatedAt, priority: issue.priority ?? 0, labelIds: issue.labelIds ?? [] });
  }
  // Questions first, then the newest.
  for (const list of Object.values(out)) list.sort((a, b) => Number(!!b.run?.waiting) - Number(!!a.run?.waiting) || b.at - a.at);
  return out;
}
