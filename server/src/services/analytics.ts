import { isClosed, type Issue } from '@brainiac/domain';
import { now, db } from '../core/admin.js';
import { authorize, visibleTeamIds, type Actor, type WorkspaceContext } from '../core/authz.js';
import { issueFromSnap, listActivity, serializeIssue } from './issues.js';
import { getProject, issueCounts, listProjects, visibleProject } from './projects.js';
import { issueVisible, scanIssuePage, visibleTeam, workspaceRef } from './teams.js';

const dayMs = 86_400_000;
const today = (t: number) => new Date(t).toISOString().slice(0, 10);
const open = (issue: Issue) => !isClosed(issue.statusCategory);
const overdue = (issue: Issue, date: string) => Boolean(issue.dueDate && issue.dueDate < date);

// Document fetches, including maximum query results and authorization lookups.
export const ANALYTICS_READ_BUDGET = 1_200;

function countByAssignee(issues: Issue[]) {
  const totals = new Map<string | null, { assigneeId: string | null; issueCount: number; completedIssueCount: number; estimateSum: number }>();
  for (const issue of issues) {
    for (const assigneeId of new Set(issue.assigneeIds.length ? issue.assigneeIds : [null])) {
      const entry = totals.get(assigneeId) ?? { assigneeId, issueCount: 0, completedIssueCount: 0, estimateSum: 0 };
      entry.issueCount++;
      if (issue.statusCategory === 'completed') entry.completedIssueCount++;
      entry.estimateSum += issue.estimate ?? 0;
      totals.set(assigneeId, entry);
    }
  }
  return [...totals.values()];
}

async function scanIssues(
  ctx: WorkspaceContext,
  options: Omit<Parameters<typeof scanIssuePage>[1], 'limit' | 'cursor'>,
  budget: number,
) {
  const peers = Math.ceil(options.teamIds.length / 30);
  if (!peers) return { issues: [], truncated: false };
  const issues: Issue[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    // scanIssuePage queries each group of 30 teams with this per-query limit.
    const limit = Math.min(100, Math.floor((budget / peers - 1) / 2));
    if (limit < 1) return { issues, truncated: true };
    budget -= peers * Math.min(200, limit * 2 + 1);
    const result = await scanIssuePage(ctx, { ...options, limit, cursor });
    issues.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { issues, truncated: cursor !== undefined };
}

export async function projectProgress(actor: Actor, workspaceId: string, projectId: string, budget = ANALYTICS_READ_BUDGET) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const project = await visibleProject(ctx, projectId);
  const { issues, truncated } = await scanIssues(ctx, {
    teamIds: await visibleTeamIds(ctx), anchor: { field: 'projectId', value: project.id },
  }, budget - 203);
  return { projectId: project.id, ...issueCounts(issues), truncated };
}

export async function projectSummary(actor: Actor, workspaceId: string, projectId: string) {
  const [project, progress] = await Promise.all([
    getProject(actor, workspaceId, projectId),
    projectProgress(actor, workspaceId, projectId, ANALYTICS_READ_BUDGET - 203),
  ]);
  return { project, progress };
}

export async function teamProgress(actor: Actor, workspaceId: string, teamId: string) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  await visibleTeam(ctx, teamId);
  const { issues, truncated } = await scanIssues(ctx, { teamIds: [teamId] }, ANALYTICS_READ_BUDGET - 3);
  return { teamId, ...issueCounts(issues), truncated };
}

export async function getWorkload(actor: Actor, workspaceId: string, teamId?: string) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const teamIds = teamId ? [(await visibleTeam(ctx, teamId)).id] : await visibleTeamIds(ctx);
  const { issues, truncated } = await scanIssues(ctx, { teamIds, match: open }, ANALYTICS_READ_BUDGET - 202);
  const assignees = countByAssignee(issues).map(({ assigneeId, issueCount, estimateSum }) =>
    ({ assigneeId, openIssueCount: issueCount, estimateSum }));
  return { assignees, truncated };
}

export async function listOverdue(actor: Actor, workspaceId: string, limit: number) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const date = today(now());
  const { issues, truncated } = await scanIssues(ctx, {
    teamIds: await visibleTeamIds(ctx), match: (issue) => open(issue) && overdue(issue, date),
  }, ANALYTICS_READ_BUDGET - 202);
  issues.sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || b.updatedAt - a.updatedAt);
  return { items: issues.slice(0, limit).map(serializeIssue), truncated: truncated || issues.length > limit };
}

async function blockers(ctx: WorkspaceContext, teamIds: Set<string>, budget: number) {
  const ws = workspaceRef(ctx.workspaceId);
  // One edge document and at most two issue documents per relation, plus a lookahead.
  const maxEdges = Math.floor((budget - 1) / 3);
  const edges = await ws.collection('relations').where('type', '==', 'blocks').limit(maxEdges + 1).get();
  const visible = edges.docs.slice(0, maxEdges).filter((edge) =>
    teamIds.has(edge.get('fromTeamId')) && teamIds.has(edge.get('toTeamId')));
  const ids = [...new Set(visible.flatMap((edge) => [String(edge.get('fromIssueId')), String(edge.get('toIssueId'))]))]
    .filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id));
  const byId = new Map<string, Issue>();
  for (let i = 0; i < ids.length; i += 200) {
    const snaps = await db.getAll(...ids.slice(i, i + 200).map((id) => ws.collection('issues').doc(id)));
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const issue = issueFromSnap(snap);
      if (teamIds.has(issue.teamId) && issueVisible(ctx, issue) && open(issue)) byId.set(issue.id, issue);
    }
  }
  const items = new Map<string, { issue: Issue; blockedBy: Map<string, Issue> }>();
  for (const edge of visible) {
    const blocker = byId.get(edge.get('fromIssueId'));
    const issue = byId.get(edge.get('toIssueId'));
    if (!blocker || !issue) continue;
    const item = items.get(issue.id) ?? { issue, blockedBy: new Map() };
    item.blockedBy.set(blocker.id, blocker);
    items.set(issue.id, item);
  }
  return { items: [...items.values()], truncated: edges.size > maxEdges };
}

export async function listBlockers(actor: Actor, workspaceId: string, limit: number) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const { items, truncated } = await blockers(ctx, new Set(await visibleTeamIds(ctx)), ANALYTICS_READ_BUDGET - 202);
  return {
    items: items.slice(0, limit).map(({ issue, blockedBy }) => ({
      issue: serializeIssue(issue), blockedBy: [...blockedBy.values()].map(serializeIssue),
    })),
    truncated: truncated || items.length > limit,
  };
}

export async function identifyRisks(actor: Actor, workspaceId: string, limit: number) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const t = now();
  const date = today(t);
  const teamIds = await visibleTeamIds(ctx);
  const overdueOrStale = (issue: Issue) =>
    open(issue) && (overdue(issue, date) || (issue.statusCategory === 'started' && issue.updatedAt < t - 14 * dayMs));
  const projectLimit = 50;
  // listProjects authorizes, reads up to 200 teams, and scans up to 4 * limit + 1 projects.
  const projectBudget = 203 + 4 * projectLimit;
  const issueBudget = Math.floor((ANALYTICS_READ_BUDGET - 202 - projectBudget) / 2);
  const [scanned, blocked, projects] = await Promise.all([
    scanIssues(ctx, { teamIds, match: overdueOrStale }, issueBudget),
    blockers(ctx, new Set(teamIds), issueBudget),
    listProjects(actor, workspaceId, projectLimit),
  ]);
  const blockedIds = new Set(blocked.items.map(({ issue }) => issue.id));
  const issues = new Map([...scanned.issues, ...blocked.items.map(({ issue }) => issue)].map((issue) => [issue.id, issue]));
  const issueRisks = [...issues.values()].slice(0, limit).map((issue) => ({
    issue: serializeIssue(issue),
    reasons: [
      ...(overdue(issue, date) ? ['overdue'] : []),
      ...(blockedIds.has(issue.id) ? ['blocked'] : []),
      ...(issue.statusCategory === 'started' && issue.updatedAt < t - 14 * dayMs ? ['stale'] : []),
    ],
  }));
  const offTrack = projects.items.filter((project) => project.health === 'off_track');
  return {
    issues: issueRisks, projects: offTrack.slice(0, limit),
    truncated: scanned.truncated || blocked.truncated || Boolean(projects.nextCursor) || issues.size > limit || offTrack.length > limit,
  };
}

export async function mySummary(actor: Actor, workspaceId: string) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const t = now();
  const date = today(t);
  const daysUntilSunday = (7 - new Date(t).getUTCDay()) % 7;
  const sunday = today(t + daysUntilSunday * dayMs);
  const { issues, truncated } = await scanIssues(ctx, {
    teamIds: await visibleTeamIds(ctx), anchor: { field: 'assigneeIds', value: actor.uid, array: true }, match: open,
  }, ANALYTICS_READ_BUDGET - 202);
  return {
    open: issues.length,
    overdue: issues.filter((issue) => overdue(issue, date)).length,
    dueThisWeek: issues.filter((issue) => issue.dueDate && issue.dueDate >= date && issue.dueDate <= sunday).length,
    truncated,
  };
}

export async function recentActivity(actor: Actor, workspaceId: string, limit: number) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const scanBudget = 400;
  const { issues, truncated } = await scanIssues(ctx, { teamIds: await visibleTeamIds(ctx) }, scanBudget);
  const latest = issues.slice(0, 50);
  if (!latest.length) return { items: [], truncated };
  // Each listActivity lookup uses up to three reads before fetching entries.
  const activityBudget = ANALYTICS_READ_BUDGET - 202 - scanBudget;
  const perIssue = Math.min(limit + 1, Math.floor(activityBudget / latest.length) - 3);
  const groups = await Promise.all(latest.map(async (issue) => {
    const entries = await listActivity(actor, workspaceId, issue.id, perIssue);
    return entries.map((entry) => ({ ...entry, identifier: issue.identifier, createdAt: Number(entry.createdAt) }));
  }));
  const all = groups.flat().sort((a, b) => b.createdAt - a.createdAt);
  return {
    items: all.slice(0, limit),
    truncated: truncated || issues.length > latest.length || all.length > limit
      || groups.some((entries) => entries.length === perIssue),
  };
}
