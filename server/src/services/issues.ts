/**
 * Issue application service — the single server-side implementation used by the REST API,
 * MCP tools, automations and integrations. The web client writes simple issue updates
 * directly to the database and uses the same domain logic.
 */
import type { Query } from '@brainiac/localdb/admin';
import type { DocumentSnapshot, Transaction } from '@brainiac/localdb/admin';
import {
  applyCustomValues,
  buildSearchTokens,
  MAX_CUSTOM_FIELDS,
  type CustomFieldDef,
  createCommentInput,
  createIssueInput,
  formatIdentifier,
  keyBetween,
  parseIdentifier,
  RELATION_TYPES,
  SCHEMA_VERSION,
  STATUS_CATEGORIES,
  shouldMoveTodoToBacklog,
  statusTransitionPatch,
  toLocalDateOnly,
  updateIssueInput,
  wouldCreateCycle,
  type Issue,
  type StatusCategory,
  type WorkflowStatus,
} from '@brainiac/domain';
import { z } from 'zod';
import { db, now } from '../core/admin.js';
import { assertCanSeeTeam, authorize, canSeeTeam, visibleTeamIds, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';

const ws = (id: string) => db.collection('workspaces').doc(id);

export function issueFromSnap(s: DocumentSnapshot): Issue {
  return { ...(s.data() as Issue), id: s.id };
}

/** Public, transport-neutral issue representation (no internal fields). */
export function serializeIssue(i: Issue) {
  const { searchTokens: _t, ...rest } = i as Issue & { searchTokens?: string[]; lastActorId?: string; lastVia?: string };
  const { lastActorId: _a, lastVia: _v, teamPrivate: _p, lastAutomation: _automation, attachmentUploads: _uploads, ...pub } = rest as Record<string, unknown>;
  return pub;
}

async function loadStatus(workspaceId: string, teamId: string, statusId: string | undefined, tx?: Transaction): Promise<WorkflowStatus> {
  if (statusId) {
    const ref = ws(workspaceId).collection('statuses').doc(statusId);
    const s = tx ? await tx.get(ref) : await ref.get();
    if (!s.exists || s.get('teamId') !== teamId) throw new AppError('invalid-argument', 'Unknown status for this team');
    return { ...(s.data() as WorkflowStatus), id: s.id };
  }
  // Default: first "unstarted" (Todo) status, else first backlog.
  const q = await ws(workspaceId).collection('statuses').where('teamId', '==', teamId).limit(50).get();
  const statuses = q.docs.map((d) => ({ ...(d.data() as WorkflowStatus), id: d.id })).sort((a, b) => a.position - b.position);
  const pick = statuses.find((s) => s.category === 'unstarted') ?? statuses.find((s) => s.category === 'backlog') ?? statuses[0];
  if (!pick) throw new AppError('failed-precondition', 'Team has no workflow statuses');
  return pick;
}

async function assertMembersExist(workspaceId: string, userIds: string[]) {
  if (!userIds.length) return;
  const refs = userIds.map((u) => ws(workspaceId).collection('members').doc(u));
  const snaps = await db.getAll(...refs);
  if (snaps.some((s) => !s.exists)) throw new AppError('invalid-argument', 'Assignee is not a workspace member');
}

async function assertSameWorkspaceRefs(workspaceId: string, refs: { labelIds?: string[]; projectId?: string | null; parentId?: string | null }) {
  const checks: Promise<void>[] = [];
  if (refs.labelIds?.length) {
    checks.push(
      db.getAll(...refs.labelIds.map((l) => ws(workspaceId).collection('labels').doc(l))).then((s) => {
        if (s.some((x) => !x.exists)) throw new AppError('invalid-argument', 'Unknown label');
      }),
    );
  }
  for (const [col, id] of [['projects', refs.projectId], ['issues', refs.parentId]] as const) {
    if (id) {
      checks.push(
        ws(workspaceId).collection(col).doc(id).get().then((s) => {
          if (!s.exists) throw new AppError('invalid-argument', `Unknown ${col.slice(0, -1)}`);
        }),
      );
    }
  }
  await Promise.all(checks);
}

export function newIssueRecord(
  id: string, actor: Actor, input: z.output<typeof createIssueInput>,
  team: { key: string; private: boolean }, number: number, status: WorkflowStatus,
  sortOrder: string, via: string = actor.via,
) {
  const teamPrivate = team.private;
  const t = now();
  const identifier = formatIdentifier(team.key, number);
  const trans = statusTransitionPatch(
    { statusCategory: 'backlog', startedAt: null, completedAt: null, canceledAt: null, dueDate: input.dueDate, startDate: input.startDate },
    status.category,
    t,
    { statusName: status.name },
  );
  const issue: Issue & { teamPrivate: boolean; lastActorId: string; lastVia: string } = {
    id,
    teamId: input.teamId,
    teamPrivate,
    number,
    identifier,
    title: input.title,
    description: input.description,
    type: input.type,
    statusId: status.id,
    ...trans,
    priority: input.priority,
    assigneeIds: input.assigneeIds,
    labelIds: input.labelIds,
    projectId: input.projectId,
    milestoneId: input.milestoneId,
    cycleId: null,
    parentId: input.parentId,
    estimate: input.estimate,
    startDate: input.startDate,
    dueDate: input.dueDate ?? trans.dueDate ?? null,
    sortOrder,
    subscriberIds: [...new Set([actor.uid, ...input.assigneeIds])].slice(0, 100),
    customFields: input.customFields,
    recurrence: null,
    creatorId: actor.uid,
    createdAt: t,
    updatedAt: t,
    archivedAt: null,
    deletedAt: null,
    draft: input.draft,
    searchTokens: buildSearchTokens(input.title, identifier),
    schemaVersion: SCHEMA_VERSION,
    lastActorId: actor.uid,
    lastVia: via,
  };
  return issue;
}

/** Validates a custom-value patch against the workspace's field definitions (bounded: ≤ MAX_CUSTOM_FIELDS docs + archived slack). */
async function resolveCustomFields(workspaceId: string, teamId: string, current: Issue['customFields'] | undefined, patch: Record<string, unknown>) {
  if (Object.keys(patch).length === 0) return { ...current };
  const snap = await ws(workspaceId).collection('fields').limit(MAX_CUSTOM_FIELDS * 4).get();
  const defs = snap.docs.map((d) => ({ ...d.data(), id: d.id }) as CustomFieldDef);
  const r = applyCustomValues(defs, teamId, current, patch);
  if (!r.ok) throw new AppError('invalid-argument', r.error);
  return r.value;
}

export async function createIssue(actor: Actor, workspaceId: string, raw: unknown): Promise<Issue> {
  const ctx = await authorize(actor, workspaceId, 'issues.create');
  const input = parse(createIssueInput, raw);
  // Drafts need author-only reads that database list queries can't prove, so they are not
  // offered on any transport until they move to an author-scoped collection.
  if (input.draft) throw new AppError('invalid-argument', 'Draft issues are not supported yet');
  const [customFields] = await Promise.all([
    resolveCustomFields(workspaceId, input.teamId, {}, input.customFields),
    assertMembersExist(workspaceId, input.assigneeIds),
    assertSameWorkspaceRefs(workspaceId, input),
  ]);
  input.customFields = customFields;

  const teamRef = ws(workspaceId).collection('teams').doc(input.teamId);
  const issueRef = ws(workspaceId).collection('issues').doc();
  const status = await loadStatus(workspaceId, input.teamId, input.statusId);

  // Bottom of the manual order (bounded: 1 read).
  const last = await ws(workspaceId).collection('issues').where('teamId', '==', input.teamId).orderBy('sortOrder', 'desc').limit(1).get();
  const sortOrder = keyBetween(last.docs[0]?.get('sortOrder') ?? null, null);

  return db.runTransaction(async (tx) => {
    const team = await tx.get(teamRef);
    if (!team.exists || team.get('archivedAt')) throw new AppError('not-found', 'Team not found');
    const teamPrivate = team.get('private') === true;
    assertCanSeeTeam(ctx, team.id, teamPrivate);
    if ((ctx.role === 'guest') && !ctx.member.teamIds.includes(team.id)) throw new AppError('permission-denied', 'Guests can only create issues in their teams');
    const number = (team.get('issueCounter') as number) + 1;
    const issue = newIssueRecord(issueRef.id, actor, input, { key: team.get('key'), private: teamPrivate }, number, status, sortOrder);
    tx.update(teamRef, { issueCounter: number });
    tx.set(issueRef, issue);
    return issue;
  });
}

export async function getIssueRef(ctx: WorkspaceContext, idOrIdentifier: string) {
  const parsed = parseIdentifier(idOrIdentifier);
  let snap: DocumentSnapshot | undefined;
  if (parsed) {
    const q = await ws(ctx.workspaceId).collection('issues').where('identifier', '==', `${parsed.teamKey}-${parsed.number}`).limit(1).get();
    snap = q.docs[0];
  } else if (/^[A-Za-z0-9_-]{1,128}$/.test(idOrIdentifier)) {
    const s = await ws(ctx.workspaceId).collection('issues').doc(idOrIdentifier).get();
    snap = s.exists ? s : undefined;
  }
  if (!snap) throw new AppError('not-found', 'Issue not found');
  const issue = issueFromSnap(snap);
  // Not-found (not forbidden) to avoid leaking existence of private-team issues.
  assertCanSeeTeam(ctx, issue.teamId, snap.get('teamPrivate') === true);
  return { ref: snap.ref, issue };
}

export async function getIssue(actor: Actor, workspaceId: string, idOrIdentifier: string): Promise<Issue> {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  return (await getIssueRef(ctx, idOrIdentifier)).issue;
}

export async function updateIssue(actor: Actor, workspaceId: string, idOrIdentifier: string, raw: unknown): Promise<Issue> {
  const ctx = await authorize(actor, workspaceId, 'issues.update');
  const patch = parse(updateIssueInput, raw);
  const { ref, issue } = await getIssueRef(ctx, idOrIdentifier);
  if (patch.assigneeIds) await assertMembersExist(workspaceId, patch.assigneeIds);
  await assertSameWorkspaceRefs(workspaceId, patch);
  if (patch.parentId && patch.parentId === issue.id) throw new AppError('invalid-argument', 'Issue cannot be its own parent');

  return db.runTransaction(async (tx) => {
    const cur = issueFromSnap(await tx.get(ref));
    const t = now();
    const update: Record<string, unknown> = { ...patch, updatedAt: t, lastActorId: actor.uid, lastVia: actor.via };
    delete update.statusId;
    // Custom values merge per key against the current document (null clears one field).
    if (patch.customFields) update.customFields = await resolveCustomFields(workspaceId, cur.teamId, cur.customFields, patch.customFields);
    if (patch.statusId && patch.statusId !== cur.statusId) {
      const status = await loadStatus(workspaceId, cur.teamId, patch.statusId, tx);
      const prev = {
        ...cur,
        dueDate: patch.dueDate !== undefined ? patch.dueDate : cur.dueDate,
        startDate: patch.startDate !== undefined ? patch.startDate : cur.startDate,
      };
      Object.assign(update, { statusId: status.id, ...statusTransitionPatch(prev, status.category, t, { statusName: status.name }) });
    }
    if (patch.title) update.searchTokens = buildSearchTokens(patch.title, cur.identifier);
    if (patch.assigneeIds) update.subscriberIds = [...new Set([...cur.subscriberIds, ...patch.assigneeIds])].slice(0, 100);
    for (const k of Object.keys(update)) if (update[k] === undefined) delete update[k];
    tx.update(ref, update);
    return { ...cur, ...update } as Issue;
  });
}

export const listIssuesQuery = z.object({
  teamId: z.string().optional(),
  assigneeId: z.string().optional(),
  projectId: z.string().optional(),
  statusCategory: z.enum(STATUS_CATEGORIES).optional(),
  priority: z.coerce.number().int().min(0).max(4).optional(),
  labelId: z.string().optional(),
  q: z.string().max(100).optional(),
  dueBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  includeArchived: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});
export type ListIssuesQuery = z.input<typeof listIssuesQuery>;

/**
 * Cursor-paginated, permission-aware issue listing. Uses at most one equality/array
 * filter in database, then post-filters within the page (and over-fetches to fill it).
 * Cursor = "<updatedAt>:<docId>".
 */
export async function listIssues(actor: Actor, workspaceId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const q = parse(listIssuesQuery, raw);
  const teams = await visibleTeamIds(ctx);
  if (q.teamId && !teams.includes(q.teamId)) return { items: [], nextCursor: null };
  const allowed = new Set(q.teamId ? [q.teamId] : teams);

  let query = ws(workspaceId).collection('issues') as Query;
  if (q.teamId) query = query.where('teamId', '==', q.teamId);
  else if (q.assigneeId) query = query.where('assigneeIds', 'array-contains', q.assigneeId);
  else if (q.projectId) query = query.where('projectId', '==', q.projectId);
  else if (q.q && q.q.trim().length >= 2) {
    const tok = q.q.trim().toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2)[0]?.slice(0, 10);
    if (tok) query = query.where('searchTokens', 'array-contains', tok);
  }
  query = query.orderBy('updatedAt', 'desc').orderBy('__name__', 'desc');
  if (q.cursor) {
    const [ts, id] = q.cursor.split(':');
    if (!ts || !id || Number.isNaN(Number(ts))) throw new AppError('invalid-argument', 'Bad cursor');
    query = query.startAfter(Number(ts), ws(workspaceId).collection('issues').doc(id));
  }

  const items: Issue[] = [];
  let lastDoc: DocumentSnapshot | null = null;
  let exhausted = false;
  // Over-fetch up to 5 batches to fill a page after post-filtering.
  for (let i = 0; i < 5 && items.length < q.limit; i++) {
    const batch = await (lastDoc ? query.startAfter(lastDoc) : query).limit(q.limit * 2).get();
    let consumed = 0;
    for (const d of batch.docs) {
      lastDoc = d;
      consumed++;
      const it = issueFromSnap(d);
      if (!allowed.has(it.teamId)) continue;
      if (!canSeeTeam(ctx, it.teamId, d.get('teamPrivate') === true)) continue;
      if (!q.includeArchived && (it.archivedAt || it.deletedAt)) continue;
      if (q.assigneeId && !it.assigneeIds.includes(q.assigneeId)) continue;
      if (q.projectId && it.projectId !== q.projectId) continue;
      if (q.statusCategory && it.statusCategory !== q.statusCategory) continue;
      if (q.priority !== undefined && it.priority !== q.priority) continue;
      if (q.labelId && !it.labelIds.includes(q.labelId)) continue;
      if (q.dueBefore && (!it.dueDate || it.dueDate > q.dueBefore)) continue;
      if (q.q) {
        const s = q.q.toLowerCase();
        if (!it.title.toLowerCase().includes(s) && !it.identifier.toLowerCase().includes(s)) continue;
      }
      items.push(it);
      if (items.length >= q.limit) break;
    }
    // Only exhausted if the final batch was short AND fully consumed (no unread rows left).
    if (batch.size < q.limit * 2 && consumed === batch.size) {
      exhausted = true;
      break;
    }
  }
  // Cursor = last scanned document (post-filtering may skip rows; resume after the scan point).
  const nextCursor = !exhausted && lastDoc ? `${lastDoc.get('updatedAt')}:${lastDoc.id}` : null;
  return { items, nextCursor };
}

export async function addComment(actor: Actor, workspaceId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'comments.create');
  const input = parse(createCommentInput, raw);
  const { ref: issueRef, issue } = await getIssueRef(ctx, input.issueId);
  const mentions = await resolveMentions(workspaceId, input.body);
  const ref = issueRef.collection('comments').doc();
  const t = now();
  const comment = {
    id: ref.id,
    issueId: issue.id,
    authorId: actor.uid,
    via: actor.via,
    body: input.body,
    mentions,
    reactions: {},
    createdAt: t,
    updatedAt: t,
    editedAt: null,
    deletedAt: null,
  };
  await ref.set(comment);
  return comment;
}

/** Mentions are written as @[Display Name](uid); only existing members are kept. */
async function resolveMentions(workspaceId: string, body: string): Promise<string[]> {
  const ids = [...new Set([...body.matchAll(/@\[[^\]]{1,100}\]\(([A-Za-z0-9_-]{1,128})\)/g)].map((m) => m[1]!))].slice(0, 50);
  if (!ids.length) return [];
  const snaps = await db.getAll(...ids.map((u) => ws(workspaceId).collection('members').doc(u)));
  return snaps.filter((s) => s.exists).map((s) => s.id);
}

export async function listComments(actor: Actor, workspaceId: string, issueIdOrIdentifier: string, limit = 50) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const { ref } = await getIssueRef(ctx, issueIdOrIdentifier);
  const snap = await ref.collection('comments').orderBy('createdAt', 'asc').limit(Math.min(limit, 200)).get();
  return snap.docs.map((d) => {
    const { lastAutomation: _automation, ...comment } = d.data();
    return comment;
  }).filter((c) => !c.deletedAt);
}

export async function listActivity(actor: Actor, workspaceId: string, issueIdOrIdentifier: string, limit = 50) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const { ref } = await getIssueRef(ctx, issueIdOrIdentifier);
  const snap = await ref.collection('activity').orderBy('createdAt', 'desc').limit(Math.min(limit, 200)).get();
  return snap.docs.map((d) => d.data());
}

export const addRelationInput = z.object({
  type: z.enum(RELATION_TYPES),
  fromIssue: z.string().min(1).max(128),
  toIssue: z.string().min(1).max(128),
});

export async function addRelation(actor: Actor, workspaceId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'issues.update');
  const input = parse(addRelationInput, raw);
  const [from, to] = await Promise.all([getIssueRef(ctx, input.fromIssue), getIssueRef(ctx, input.toIssue)]);
  if (from.issue.id === to.issue.id) throw new AppError('invalid-argument', 'Cannot relate an issue to itself');
  const rels = ws(workspaceId).collection('relations');
  if (input.type === 'blocks') {
    // Bounded cycle check over the blocking neighbourhood (≤ 500 edges).
    const edges = await rels.where('type', '==', 'blocks').limit(500).get();
    const list = edges.docs.map((d) => ({ from: d.get('fromIssueId') as string, to: d.get('toIssueId') as string }));
    if (wouldCreateCycle(list, from.issue.id, to.issue.id)) throw new AppError('failed-precondition', 'This dependency would create a cycle');
  }
  const dup = await rels.where('fromIssueId', '==', from.issue.id).where('toIssueId', '==', to.issue.id).where('type', '==', input.type).limit(1).get();
  if (!dup.empty) return dup.docs[0]!.data();
  const ref = rels.doc();
  const rel = {
    id: ref.id,
    type: input.type,
    fromIssueId: from.issue.id,
    toIssueId: to.issue.id,
    fromTeamId: from.issue.teamId,
    toTeamId: to.issue.teamId,
    createdBy: actor.uid,
    createdAt: now(),
  };
  await ref.set(rel);
  return rel;
}

export async function listRelations(actor: Actor, workspaceId: string, issueIdOrIdentifier: string) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const { issue } = await getIssueRef(ctx, issueIdOrIdentifier);
  const rels = ws(workspaceId).collection('relations');
  const [out, inc] = await Promise.all([
    rels.where('fromIssueId', '==', issue.id).limit(100).get(),
    rels.where('toIssueId', '==', issue.id).limit(100).get(),
  ]);
  // Hide relations whose other endpoint lives in a team the caller can't see.
  const visible = new Set(await visibleTeamIds(ctx));
  return [...out.docs, ...inc.docs]
    .map((d) => d.data())
    .filter((r) => visible.has(r.fromTeamId as string) && visible.has(r.toTeamId as string));
}

/** Issues blocked by an open issue (for blocker reports). */
export async function listBlocked(actor: Actor, workspaceId: string, limit = 50) {
  const ctx = await authorize(actor, workspaceId, 'issues.read');
  const teams = new Set(await visibleTeamIds(ctx));
  const edges = await ws(workspaceId).collection('relations').where('type', '==', 'blocks').limit(500).get();
  const ids = [...new Set(edges.docs.flatMap((d) => [d.get('fromIssueId') as string, d.get('toIssueId') as string]))].slice(0, 300);
  if (!ids.length) return [];
  const snaps = await db.getAll(...ids.map((i) => ws(workspaceId).collection('issues').doc(i)));
  const byId = new Map(snaps.filter((s) => s.exists).map((s) => [s.id, issueFromSnap(s)]));
  const open = (c: StatusCategory) => c !== 'completed' && c !== 'canceled';
  const out: { issue: Issue; blockedBy: Issue[] }[] = [];
  for (const d of edges.docs) {
    const blocker = byId.get(d.get('fromIssueId'));
    const blocked = byId.get(d.get('toIssueId'));
    if (!blocker || !blocked || !open(blocker.statusCategory) || !open(blocked.statusCategory)) continue;
    if (!teams.has(blocker.teamId) || !teams.has(blocked.teamId)) continue;
    const entry = out.find((o) => o.issue.id === blocked.id);
    if (entry) entry.blockedBy.push(blocker);
    else out.push({ issue: blocked, blockedBy: [blocker] });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Moves Todo tasks that are overdue or have no due date to their team's Backlog status.
 * Pages through all Todo tasks (bounded pages); teams without a Backlog status are left alone.
 */
export async function sweepTodoToBacklog(pageSize = 200) {
  const t = now();
  const today = toLocalDateOnly(t);
  const backlogs = new Map<string, WorkflowStatus | null>();
  const backlogFor = async (wsId: string, teamId: string) => {
    const key = `${wsId}/${teamId}`;
    if (!backlogs.has(key)) {
      const q = await ws(wsId).collection('statuses').where('teamId', '==', teamId).limit(50).get();
      const list = q.docs.map((d) => ({ ...(d.data() as WorkflowStatus), id: d.id })).filter((s) => s.category === 'backlog').sort((a, b) => a.position - b.position);
      backlogs.set(key, list[0] ?? null);
    }
    return backlogs.get(key)!;
  };
  let moved = 0;
  let cursor: DocumentSnapshot | undefined;
  do {
    const base = db.collectionGroup('issues').where('statusCategory', '==', 'unstarted').limit(pageSize);
    const page = await (cursor ? base.startAfter(cursor) : base).get();
    for (const doc of page.docs) {
      const wsRef = doc.ref.parent.parent;
      if (!wsRef || wsRef.parent.path !== 'workspaces') continue;
      const seen = doc.data() as Issue;
      if (!shouldMoveTodoToBacklog(seen, today)) continue;
      const backlog = await backlogFor(wsRef.id, seen.teamId);
      if (!backlog) continue;
      await db.runTransaction(async (tx) => {
        const cur = (await tx.get(doc.ref)).data() as Issue | undefined;
        if (!cur || !shouldMoveTodoToBacklog(cur, today)) return;
        tx.update(doc.ref, {
          statusId: backlog.id, ...statusTransitionPatch(cur, backlog.category, t, { statusName: backlog.name }),
          updatedAt: t, lastVia: 'system',
        });
        moved++;
      });
    }
    cursor = page.size === pageSize ? page.docs.at(-1) : undefined;
  } while (cursor);
  return moved;
}
