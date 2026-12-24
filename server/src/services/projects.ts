import { atLeast, idSchema, type Issue, type Milestone, type Project } from '@brainiac/domain';
import {
  milestoneCreate, milestoneUpdate, projectCreate, projectUpdate,
} from '@brainiac/mcp';
import type { Transaction } from '@brainiac/localdb/admin';
import { z } from 'zod';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, visibleTeamIds, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { assertActiveMembers, collectIssues, pageById, visibleTeam, workspaceRef } from './teams.js';

export function canSeeProject(ctx: WorkspaceContext, project: Project) {
  return Boolean(project.name) && (!project.private || atLeast(ctx.role, 'admin')
    || project.leadId === ctx.actor.uid || project.memberIds?.includes(ctx.actor.uid));
}

export async function visibleProject(ctx: WorkspaceContext, projectId: string, tx?: Transaction): Promise<Project> {
  const ref = workspaceRef(ctx.workspaceId).collection('projects').doc(parse(idSchema, projectId));
  const snap = tx ? await tx.get(ref) : await ref.get();
  const project = { ...(snap.data() as Project), id: snap.id };
  if (!snap.exists || !canSeeProject(ctx, project)) throw new AppError('not-found', 'Project not found');
  return project;
}

function publicProject(project: Project, teams: Set<string>) {
  const { issueCount: _count, completedIssueCount: _done, ...data } = project;
  return { ...data, teamIds: (data.teamIds ?? []).filter((id) => teams.has(id)) };
}

export async function listProjects(actor: Actor, workspaceId: string, limit: number, cursor?: string) {
  const ctx = await authorize(actor, workspaceId, 'workspace.read');
  const teams = new Set(await visibleTeamIds(ctx));
  return pageById(workspaceRef(workspaceId).collection('projects'), limit, cursor, (snap) => {
    const project = { ...(snap.data() as Project), id: snap.id };
    return !project.archivedAt && canSeeProject(ctx, project) ? publicProject(project, teams) : null;
  });
}

export async function getProject(actor: Actor, workspaceId: string, projectId: string) {
  const ctx = await authorize(actor, workspaceId, 'workspace.read');
  const [project, teams] = await Promise.all([visibleProject(ctx, projectId), visibleTeamIds(ctx)]);
  return publicProject(project, new Set(teams));
}

async function validateProjectRefs(ctx: WorkspaceContext, fields: Partial<Project>) {
  await Promise.all([
    assertActiveMembers(ctx.workspaceId, [...(fields.memberIds ?? []), ...(fields.leadId ? [fields.leadId] : [])]),
    ...[...new Set(fields.teamIds ?? [])].map((id) => visibleTeam(ctx, id)),
  ]);
}

function checkDates(project: Pick<Project, 'startDate' | 'targetDate'>) {
  if (project.startDate && project.targetDate && project.startDate > project.targetDate) {
    throw new AppError('invalid-argument', 'Target date precedes start date');
  }
}

export async function createProject(actor: Actor, workspaceId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'projects.create');
  const input = parse(projectCreate, raw);
  await validateProjectRefs(ctx, input);
  checkDates(input);
  const ref = workspaceRef(workspaceId).collection('projects').doc();
  const project: Project = {
    ...input, id: ref.id, leadId: input.private && !input.leadId ? actor.uid : input.leadId,
    memberIds: [...new Set(input.memberIds)], teamIds: [...new Set(input.teamIds)],
    issueCount: 0, completedIssueCount: 0, createdAt: now(), updatedAt: now(), archivedAt: null,
  };
  if (!canSeeProject(ctx, project)) throw new AppError('invalid-argument', 'Include yourself as project lead or member');
  await ref.create(project);
  await audit(workspaceId, actor, 'project.created', 'project', ref.id);
  return publicProject(project, new Set(project.teamIds));
}

export async function updateProject(actor: Actor, workspaceId: string, projectId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'projects.update');
  const patch = parse(projectUpdate, raw);
  await visibleProject(ctx, projectId);
  await validateProjectRefs(ctx, patch);
  const ref = workspaceRef(workspaceId).collection('projects').doc(projectId);
  const project = await db.runTransaction(async (tx) => {
    const current = await visibleProject(ctx, projectId, tx);
    // Documents denormalize project privacy as `restricted` (rules can't read the project in list
    // queries), so a privacy change re-labels the project's documents in the same transaction.
    const privacyChanged = patch.private !== undefined && patch.private !== (current.private === true);
    const linkedDocs = privacyChanged
      ? await tx.get(workspaceRef(workspaceId).collection('documents').where('projectId', '==', projectId).limit(400))
      : null;
    if (linkedDocs && linkedDocs.size >= 400) {
      throw new AppError('failed-precondition', 'Too many linked documents to change privacy in one step');
    }
    const update = { ...patch, updatedAt: now() };
    const next = { ...current, ...update };
    checkDates(next);
    if (!canSeeProject(ctx, next)) throw new AppError('invalid-argument', 'You must retain access to the project');
    tx.update(ref, update);
    for (const d of linkedDocs?.docs ?? []) tx.update(d.ref, { restricted: patch.private === true });
    return next;
  });
  await audit(workspaceId, actor, 'project.updated', 'project', projectId);
  return publicProject(project, new Set(await visibleTeamIds(ctx)));
}

export function issueCounts(issues: Issue[]) {
  const byStatus: Record<string, number> = Object.create(null);
  const byStatusCategory: Record<string, number> = Object.create(null);
  let completedIssueCount = 0;
  for (const issue of issues) {
    byStatus[issue.statusId] = (byStatus[issue.statusId] ?? 0) + 1;
    byStatusCategory[issue.statusCategory] = (byStatusCategory[issue.statusCategory] ?? 0) + 1;
    if (issue.statusCategory === 'completed') completedIssueCount++;
  }
  return { issueCount: issues.length, completedIssueCount, byStatus, byStatusCategory };
}

export async function getProjectProgress(actor: Actor, workspaceId: string, projectId: string) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const project = await visibleProject(ctx, projectId);
  const { issues, truncated } = await collectIssues(ctx, {
    teamIds: await visibleTeamIds(ctx), anchor: { field: 'projectId', value: projectId },
  });
  return { projectId: project.id, ...issueCounts(issues), truncated };
}

function milestoneRef(workspaceId: string, projectId: string, milestoneId: string) {
  return workspaceRef(workspaceId).collection('projects').doc(projectId)
    .collection('milestones').doc(parse(idSchema, milestoneId));
}

export async function listMilestones(actor: Actor, workspaceId: string, projectId: string, limit: number) {
  const ctx = await authorize(actor, workspaceId, 'workspace.read');
  await visibleProject(ctx, projectId);
  const snap = await workspaceRef(workspaceId).collection('projects').doc(projectId)
    .collection('milestones').orderBy('position').limit(limit).get();
  return snap.docs.map((d) => ({ ...(d.data() as Milestone), id: d.id, projectId }));
}

export async function visibleMilestone(ctx: WorkspaceContext, projectId: string, milestoneId: string, tx?: Transaction) {
  await visibleProject(ctx, projectId, tx);
  const ref = milestoneRef(ctx.workspaceId, projectId, milestoneId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw new AppError('not-found', 'Milestone not found');
  return { ...(snap.data() as Milestone), id: snap.id, projectId };
}

export async function getMilestone(actor: Actor, workspaceId: string, projectId: string, milestoneId: string) {
  const ctx = await authorize(actor, workspaceId, 'workspace.read');
  return visibleMilestone(ctx, projectId, milestoneId);
}

export async function createMilestone(actor: Actor, workspaceId: string, projectId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'projects.update');
  const input = parse(milestoneCreate, raw);
  const item = await db.runTransaction(async (tx) => {
    await visibleProject(ctx, projectId, tx);
    const ref = workspaceRef(workspaceId).collection('projects').doc(projectId).collection('milestones').doc();
    const item: Milestone = { ...input, id: ref.id, projectId };
    tx.create(ref, item);
    return item;
  });
  await audit(workspaceId, actor, 'milestone.created', 'milestone', item.id);
  return item;
}

export async function updateMilestone(actor: Actor, workspaceId: string, projectId: string, milestoneId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'projects.update');
  const patch = parse(milestoneUpdate, raw);
  const item = await db.runTransaction(async (tx) => {
    const current = await visibleMilestone(ctx, projectId, milestoneId, tx);
    if (Object.keys(patch).length) tx.update(milestoneRef(workspaceId, projectId, milestoneId), patch);
    return { ...current, ...patch };
  });
  await audit(workspaceId, actor, 'milestone.updated', 'milestone', milestoneId);
  return item;
}

export async function deleteMilestone(actor: Actor, workspaceId: string, projectId: string, milestoneId: string, confirm: boolean) {
  const ctx = await authorize(actor, workspaceId, 'projects.update');
  parse(z.literal(true), confirm);
  await db.runTransaction(async (tx) => {
    await visibleMilestone(ctx, projectId, milestoneId, tx);
    const linked = await tx.get(workspaceRef(workspaceId).collection('issues')
      .where('milestoneId', '==', milestoneId).where('projectId', '==', projectId).limit(1));
    if (!linked.empty) throw new AppError('failed-precondition', 'Milestone is in use');
    tx.delete(milestoneRef(workspaceId, projectId, milestoneId));
  });
  await audit(workspaceId, actor, 'milestone.deleted', 'milestone', milestoneId);
  return { id: milestoneId, deleted: true };
}
