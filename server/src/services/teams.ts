import type { QueryDocumentSnapshot } from '@brainiac/localdb/admin';
import { idSchema, type Issue, type Member, type Team, type Workspace } from '@brainiac/domain';
import { FieldPath, type Query, type Transaction } from '@brainiac/localdb/admin';
import { db } from '../core/admin.js';
import { authorize, canSeeTeam, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { issueFromSnap } from './issues.js';

export function workspaceRef(workspaceId: string) {
  return db.collection('workspaces').doc(workspaceId);
}

export async function visibleTeam(ctx: WorkspaceContext, teamId: string, tx?: Transaction): Promise<Team> {
  const ref = workspaceRef(ctx.workspaceId).collection('teams').doc(parse(idSchema, teamId));
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists || snap.get('archivedAt') || !canSeeTeam(ctx, teamId, snap.get('private') === true)) {
    throw new AppError('not-found', 'Team not found');
  }
  return { ...(snap.data() as Team), id: snap.id };
}

export async function listTeams(actor: Actor, workspaceId: string) {
  const ctx = await authorize(actor, workspaceId, 'workspace.read');
  const snap = await workspaceRef(workspaceId).collection('teams').limit(200).get();
  return snap.docs.filter((d) => !d.get('archivedAt') && canSeeTeam(ctx, d.id, d.get('private') === true))
    .map((d) => {
      const { memberIds, ...team } = d.data() as Team;
      return { ...team, id: d.id, memberIds: team.private ? memberIds : [] };
    });
}

export async function assertActiveMembers(workspaceId: string, ids: string[]) {
  if (!ids.length) return [];
  const refs = [...new Set(ids)].map((id) => workspaceRef(workspaceId).collection('members').doc(parse(idSchema, id)));
  const members = await db.getAll(...refs);
  if (members.some((m) => !m.exists || m.get('deactivated'))) throw new AppError('not-found', 'Workspace member not found');
  return members.map((m) => ({ ...(m.data() as Member), userId: m.id }));
}

export async function getWorkspace(actor: Actor, workspaceId: string) {
  const ctx = await authorize(actor, workspaceId, 'workspace.read');
  const snap = await workspaceRef(workspaceId).get();
  if (!snap.exists) throw new AppError('not-found', 'Workspace not found');
  return { ...(snap.data() as Workspace), id: snap.id, role: ctx.role };
}

export async function listWorkspaces(actor: Actor) {
  if (actor.token) {
    const { id, name, role, slug } = await getWorkspace(actor, actor.token.workspaceId);
    return [{ id, name, role, slug }];
  }
  const snap = await db.collection('users').doc(actor.uid).collection('memberships').limit(100).get();
  const workspaces = await Promise.all(snap.docs.map(async ({ id }) => {
    try {
      const { name, role, slug } = await getWorkspace(actor, id);
      return { id, name, role, slug };
    } catch (error) {
      if (error instanceof AppError && ['not-found', 'permission-denied'].includes(error.code)) return null;
      throw error;
    }
  }));
  return workspaces.filter((w) => w !== null);
}

export async function pageById<T>(
  query: Query, limit: number, cursor: string | undefined,
  visible: (doc: QueryDocumentSnapshot) => T | null | Promise<T | null>,
) {
  query = query.orderBy(FieldPath.documentId());
  if (cursor) query = query.startAfter(parse(idSchema, cursor));
  const snap = await query.limit(limit * 4 + 1).get();
  const items: T[] = [];
  const docs = snap.docs.slice(0, limit * 4);
  const candidates = await Promise.all(docs.map(visible));
  for (const [index, item] of candidates.entries()) {
    if (item !== null) items.push(item);
    if (items.length === limit) {
      return { items, nextCursor: index + 1 < snap.size ? docs[index]!.id : undefined };
    }
  }
  return { items, nextCursor: snap.size > docs.length ? docs.at(-1)?.id : undefined };
}

export async function listMembers(actor: Actor, workspaceId: string, limit: number, cursor?: string) {
  const ctx = await authorize(actor, workspaceId, 'members.read');
  const teamIds = new Set((await listVisibleTeamsForMembers(ctx)).map((team) => team.id));
  return pageById(workspaceRef(workspaceId).collection('members'), limit, cursor, (doc) => {
    const member = doc.data() as Member;
    if (member.deactivated) return null;
    return {
      userId: doc.id, role: member.role, displayName: member.displayName, photoURL: member.photoURL,
      joinedAt: member.joinedAt, teamIds: (member.teamIds ?? []).filter((id) => teamIds.has(id)),
    };
  });
}

async function listVisibleTeamsForMembers(ctx: WorkspaceContext) {
  const snap = await workspaceRef(ctx.workspaceId).collection('teams').limit(200).get();
  return snap.docs.filter((d) => !d.get('archivedAt') && canSeeTeam(ctx, d.id, d.get('private') === true));
}

export function issueVisible(ctx: WorkspaceContext, issue: Issue, includeArchived = false) {
  const stored = issue as Issue & { teamPrivate?: boolean };
  return canSeeTeam(ctx, issue.teamId, stored.teamPrivate === true)
    && (includeArchived || (!issue.archivedAt && !issue.deletedAt))
    && (!issue.draft || issue.creatorId === ctx.actor.uid);
}

type IssueAnchor =
  | { field: 'projectId'; value: string }
  | { field: 'assigneeIds' | 'searchTokens'; value: string; array: true };

const issueCursor = /^(\d{1,16}):([A-Za-z0-9_-]{1,128})$/;

function compareIssues(a: Issue, b: Issue) {
  return b.updatedAt - a.updatedAt || (a.id === b.id ? 0 : a.id > b.id ? -1 : 1);
}

/** Bounded merge of team-filtered database queries. The cursor advances across filtered-out rows. */
export async function scanIssuePage(ctx: WorkspaceContext, options: {
  teamIds: string[]; limit: number; cursor?: string; anchor?: IssueAnchor;
  includeArchived?: boolean; match?: (issue: Issue) => boolean;
}) {
  const coll = workspaceRef(ctx.workspaceId).collection('issues');
  const cursor = options.cursor ? issueCursor.exec(options.cursor) : null;
  if (options.cursor && !cursor) throw new AppError('invalid-argument', 'Bad issue cursor');
  const batchSize = Math.min(200, options.limit * 2 + 1);
  const peers = [];
  for (let i = 0; i < options.teamIds.length; i += 30) {
    let query = coll.where('teamId', 'in', options.teamIds.slice(i, i + 30));
    if (options.anchor) {
      query = query.where(options.anchor.field, 'array' in options.anchor ? 'array-contains' : '==', options.anchor.value);
    }
    query = query.orderBy('updatedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
    if (cursor) query = query.startAfter(Number(cursor[1]), coll.doc(cursor[2]!));
    peers.push(query.limit(batchSize).get());
  }
  const batches = await Promise.all(peers);
  const saturated = batches.filter((batch) => batch.size === batchSize);
  const frontier = saturated.map((batch) => issueFromSnap(batch.docs.at(-1)!)).sort(compareIssues)[0];
  const rows = batches.flatMap((batch) => batch.docs.map(issueFromSnap)).sort(compareIssues)
    .filter((issue) => !frontier || compareIssues(issue, frontier) <= 0);
  const items = [];
  for (const [index, issue] of rows.entries()) {
    if (issueVisible(ctx, issue, options.includeArchived) && (!options.match || options.match(issue))) items.push(issue);
    if (items.length === options.limit && index + 1 < rows.length) {
      return { items, nextCursor: `${issue.updatedAt}:${issue.id}` };
    }
  }
  return { items, nextCursor: frontier ? `${frontier.updatedAt}:${frontier.id}` : undefined };
}

export async function collectIssues(ctx: WorkspaceContext, options: {
  teamIds: string[]; anchor?: IssueAnchor; match?: (issue: Issue) => boolean;
}) {
  let cursor: string | undefined;
  const issues: Issue[] = [];
  for (let i = 0; i < 5; i++) {
    const page = await scanIssuePage(ctx, { ...options, limit: 100, cursor });
    issues.push(...page.items);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return { issues, truncated: cursor !== undefined };
}
