import {
  buildSearchTokens, createIssueInput, parseIdentifier, statusTransitionPatch,
  type Issue, type WorkflowStatus,
} from '@brainiac/domain';
import { issueUpdate, type OperationInput } from '@brainiac/mcp';
import type { Transaction } from '@brainiac/localdb/admin';
import type { z } from 'zod';
import { db, now } from '../core/admin.js';
import { authorize, canSeeTeam, visibleTeamIds, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import * as issues from '../services/issues.js';
import { visibleMilestone, visibleProject } from '../services/projects.js';
import { assertActiveMembers, issueVisible, scanIssuePage, visibleTeam, workspaceRef } from '../services/teams.js';

export async function visibleIssue(ctx: WorkspaceContext, id: string, includeArchived = false) {
  const found = await issues.getIssueRef(ctx, id);
  await visibleTeam(ctx, found.issue.teamId);
  if (!issueVisible(ctx, found.issue, includeArchived)) throw new AppError('not-found', 'Issue not found');
  return found;
}

export async function listVisibleIssues(actor: Actor, { workspaceId, ...query }: OperationInput<'listIssues'>) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const teamIds = query.teamId ? [(await visibleTeam(ctx, query.teamId)).id] : await visibleTeamIds(ctx);
  if (query.projectId) await visibleProject(ctx, query.projectId);
  if (query.teamId) {
    const page = await issues.listIssues(actor, workspaceId, query);
    return { items: page.items.filter((issue) => issueVisible(ctx, issue, query.includeArchived)), nextCursor: page.nextCursor ?? undefined };
  }
  const q = query.q?.toLowerCase();
  const identifier = q ? parseIdentifier(q) : null;
  const token = q ? q.match(/[a-z0-9]{2,}/)?.[0]?.slice(0, 10) : undefined;
  const anchor = query.assigneeId ? { field: 'assigneeIds', value: query.assigneeId, array: true } as const
    : query.projectId ? { field: 'projectId', value: query.projectId } as const
      : token ? { field: 'searchTokens', value: token, array: true } as const : undefined;
  return scanIssuePage(ctx, {
    teamIds, limit: query.limit, cursor: query.cursor, anchor, includeArchived: query.includeArchived,
    match: (issue) => (!query.assigneeId || issue.assigneeIds.includes(query.assigneeId!))
      && (!query.projectId || issue.projectId === query.projectId)
      && (!query.statusCategory || issue.statusCategory === query.statusCategory)
      && (query.priority === undefined || issue.priority === query.priority)
      && (!query.labelId || issue.labelIds.includes(query.labelId!))
      && (!query.dueBefore || Boolean(issue.dueDate && issue.dueDate <= query.dueBefore))
      && (!q || (identifier ? issue.identifier.toLowerCase() === q : issue.title.toLowerCase().includes(q) || issue.identifier.toLowerCase().includes(q))),
  });
}

type References = Partial<Pick<Issue, 'assigneeIds' | 'labelIds' | 'projectId' | 'milestoneId' | 'parentId'>>;

async function checkReferences(ctx: WorkspaceContext, teamId: string, patch: References, current?: Issue, tx?: Transaction) {
  const team = await visibleTeam(ctx, teamId, tx);
  const ws = workspaceRef(ctx.workspaceId);
  if (patch.assigneeIds?.length) {
    const members = await assertActiveMembers(ctx.workspaceId, patch.assigneeIds);
    if (members.some((member) => !canSeeTeam({ ...ctx, member, role: member.role }, teamId, team.private))) {
      throw new AppError('not-found', 'Assignee cannot access this team');
    }
  }
  if (patch.labelIds?.length) {
    const refs = [...new Set(patch.labelIds)].map((id) => ws.collection('labels').doc(id));
    const labels = tx ? await tx.getAll(...refs) : await db.getAll(...refs);
    if (labels.some((label) => !label.exists || (label.get('teamId') && label.get('teamId') !== teamId))) {
      throw new AppError('not-found', 'Label not found');
    }
  }
  if (patch.projectId) await visibleProject(ctx, patch.projectId, tx);
  if (patch.milestoneId !== undefined || patch.projectId !== undefined) {
    const projectId = patch.projectId === undefined ? current?.projectId : patch.projectId;
    const milestoneId = patch.milestoneId === undefined ? current?.milestoneId : patch.milestoneId;
    if (milestoneId) {
      if (!projectId) throw new AppError('invalid-argument', 'A milestone requires a project');
      await visibleMilestone(ctx, projectId, milestoneId, tx);
    }
  }
  if (patch.parentId) {
    const visited = new Set(current ? [current.id] : []);
    let parentId: string | null = patch.parentId;
    while (parentId) {
      if (visited.size >= 50 || visited.has(parentId)) throw new AppError('failed-precondition', 'Invalid issue parent chain');
      visited.add(parentId);
      const ref = ws.collection('issues').doc(parentId);
      const row = tx ? await tx.get(ref) : await ref.get();
      if (!row.exists) throw new AppError('not-found', 'Parent issue not found');
      const parent = issues.issueFromSnap(row);
      if (parent.teamId !== teamId || !issueVisible(ctx, parent)) throw new AppError('not-found', 'Parent issue not found');
      parentId = parent.parentId;
    }
  }
}

export async function createVisibleIssue(actor: Actor, workspaceId: string, raw: z.input<typeof createIssueInput>) {
  const ctx = await authorize(actor, workspaceId, 'issues.create');
  const input = parse(createIssueInput, raw);
  await checkReferences(ctx, input.teamId, input);
  return issues.createIssue(actor, workspaceId, input);
}

export async function createSubtask(actor: Actor, { workspaceId, issueId, ...fields }: OperationInput<'createSubtask'>) {
  const ctx = await authorize(actor, workspaceId, 'issues.create');
  const { issue: parent } = await visibleIssue(ctx, issueId);
  return createVisibleIssue(actor, workspaceId, { ...fields, teamId: parent.teamId, parentId: parent.id });
}

export async function patchIssue(actor: Actor, { workspaceId, issueId, ...patch }: OperationInput<'updateIssue'>) {
  const ctx = await authorize(actor, workspaceId, 'issues.update');
  const input = parse(issueUpdate, patch);
  const { ref } = await visibleIssue(ctx, issueId);
  // The legacy service's schema applies create defaults to omitted PATCH fields.
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AppError('not-found', 'Issue not found');
    const issue = issues.issueFromSnap(snap);
    if (!issueVisible(ctx, issue)) throw new AppError('not-found', 'Issue not found');
    await checkReferences(ctx, issue.teamId, input, issue, tx);
    const { statusId, ...fields } = input;
    const timestamp = now();
    const changes = { ...fields, updatedAt: timestamp, lastActorId: actor.uid, lastVia: actor.via } as Partial<Issue>
      & { lastActorId: string; lastVia: string };
    if (statusId && statusId !== issue.statusId) {
      const status = await tx.get(workspaceRef(workspaceId).collection('statuses').doc(statusId));
      if (!status.exists || status.get('teamId') !== issue.teamId) throw new AppError('not-found', 'Status not found');
      changes.statusId = statusId;
      const nextStatus = status.data() as WorkflowStatus;
      const prev = {
        ...issue,
        dueDate: fields.dueDate !== undefined ? fields.dueDate : issue.dueDate,
        startDate: fields.startDate !== undefined ? fields.startDate : issue.startDate,
      };
      Object.assign(changes, statusTransitionPatch(prev, nextStatus.category, timestamp, { statusName: nextStatus.name }));
    }
    if (fields.title) changes.searchTokens = buildSearchTokens(fields.title, issue.identifier);
    if (fields.assigneeIds) changes.subscriberIds = [...new Set([...issue.subscriberIds, ...fields.assigneeIds])].slice(0, 100);
    if (changes.startDate !== null || changes.dueDate !== null) {
      const next = { ...issue, ...changes };
      if (next.startDate && next.dueDate && next.startDate > next.dueDate) {
        throw new AppError('invalid-argument', 'Issue due date precedes its start date');
      }
    }
    tx.update(ref, changes);
    return { ...issue, ...changes };
  });
}

export async function listVisibleRelations(actor: Actor, workspaceId: string, issueId: string) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const { issue } = await visibleIssue(ctx, issueId);
  const edges = await issues.listRelations(actor, workspaceId, issue.id);
  const ids = [...new Set(edges.map((edge) => edge.fromIssueId === issue.id ? edge.toIssueId : edge.fromIssueId))]
    .filter((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id));
  if (!ids.length) return [];
  const other = await db.getAll(...ids.map((id) => workspaceRef(workspaceId).collection('issues').doc(id)));
  const visible = new Set(other.filter((snap) => {
    if (!snap.exists) return false;
    const issue = issues.issueFromSnap(snap);
    return issueVisible(ctx, issue);
  }).map((snap) => snap.id));
  return edges.filter((edge) => visible.has(edge.fromIssueId === issue.id ? edge.toIssueId : edge.fromIssueId));
}
