import { useMemo } from 'react';
import {
  collection,
  doc,
  limit,
  orderBy,
  query,
  runTransaction,
  updateDoc,
  where,
  type QueryConstraint,
} from '@brainiac/localdb/client';
import {
  atLeast,
  buildSearchTokens,
  formatIdentifier,
  keyBetween,
  SCHEMA_VERSION,
  statusTransitionPatch,
  type Comment,
  type Issue,
  type Member,
  type Team,
  type WorkflowStatus,
} from '@brainiac/domain';
import { db, auth } from '@/lib/local';
import { desktop } from '@/lib/desktop';
import { useStartTask } from '@/stores/start-task';
import { useLiveQuery } from '@/hooks/useLive';
import type { WorkspaceData } from './workspace';

const ISSUE_LIMIT = 1000;
const mapIssue = (id: string, d: Record<string, unknown>) => ({ ...(d as unknown as Issue), id });

/**
 * Builds the set of queries whose union = all issues matching `constraints`
 * that the current member may read. Mirrors the server canSeeTeam() so every query
 * is provably allowed (rules reject queries they can't prove).
 */
export function scopedIssueConstraints(me: Member, teams: Team[]): QueryConstraint[][] {
  if (atLeast(me.role, 'admin')) return [[]];
  const mine = new Set(me.teamIds ?? []);
  if (atLeast(me.role, 'member')) {
    const privateMine = teams.filter((t) => t.private && mine.has(t.id)).map((t) => t.id);
    const out: QueryConstraint[][] = [[where('teamPrivate', '==', false)]];
    for (let i = 0; i < privateMine.length; i += 30) out.push([where('teamId', 'in', privateMine.slice(i, i + 30))]);
    return out;
  }
  const ids = [...mine];
  const out: QueryConstraint[][] = [];
  for (let i = 0; i < ids.length; i += 30) out.push([where('teamId', 'in', ids.slice(i, i + 30))]);
  return out;
}

function teamScope(team: Team): QueryConstraint[] {
  return [where('teamId', '==', team.id), where('teamPrivate', '==', team.private)];
}

/** Live, bounded issues for one team (non-archived, most recently updated first). */
export function useTeamIssues(ws: WorkspaceData, teamId: string | undefined) {
  const team = teamId ? ws.teamById.get(teamId) : undefined;
  const wsId = ws.workspace.id;
  return useLiveQuery<Issue>(
    team
      ? query(collection(db, `workspaces/${wsId}/issues`), ...teamScope(team), where('archivedAt', '==', null), orderBy('updatedAt', 'desc'), limit(ISSUE_LIMIT))
      : null,
    mapIssue,
    [wsId, team?.id, team?.private],
  );
}

/** Union of several scoped live queries (≤ a few). */
function useScopedIssues(ws: WorkspaceData, extra: QueryConstraint[], key: string, max = 500) {
  const scopes = useMemo(() => scopedIssueConstraints(ws.me, ws.teams), [ws.me, ws.teams]);
  const wsId = ws.workspace.id;
  const scopeKey = JSON.stringify([ws.me.role, ws.me.teamIds, ws.teams.map((t) => [t.id, t.private])]);
  const q = (i: number) =>
    scopes[i] ? query(collection(db, `workspaces/${wsId}/issues`), ...scopes[i]!, ...extra, where('archivedAt', '==', null), orderBy('updatedAt', 'desc'), limit(max)) : null;
  // Fixed number of hooks (max 3 scopes); beyond that we degrade to the first 3 chunks.
  const a = useLiveQuery<Issue>(q(0), mapIssue, [wsId, scopeKey, key, 0]);
  const b = useLiveQuery<Issue>(q(1), mapIssue, [wsId, scopeKey, key, 1]);
  const c = useLiveQuery<Issue>(q(2), mapIssue, [wsId, scopeKey, key, 2]);
  return useMemo(() => {
    const m = new Map<string, Issue>();
    for (const x of [...a.data, ...b.data, ...c.data]) if (!ws.archivedTeamIds.has(x.teamId)) m.set(x.id, x);
    return { data: [...m.values()], loading: a.loading || b.loading || c.loading, error: a.error ?? b.error ?? c.error };
  }, [a, b, c, ws.archivedTeamIds]);
}

/** Every issue the member can see, newest first. */
export function useWorkspaceIssues(ws: WorkspaceData) {
  return useScopedIssues(ws, [], 'workspace');
}

export function useProjectIssues(ws: WorkspaceData, projectId: string | undefined) {
  return useScopedIssues(ws, projectId ? [where('projectId', '==', projectId)] : [], `project:${projectId}`);
}

export function useSubIssues(ws: WorkspaceData, parentId: string | undefined) {
  return useScopedIssues(ws, parentId ? [where('parentId', '==', parentId)] : [], `parent:${parentId}`, 200);
}

// ------------------------------------------------------------------ mutations

export interface NewIssue {
  teamId: string;
  title: string;
  description?: string;
  statusId?: string;
  priority?: Issue['priority'];
  assigneeIds?: string[];
  labelIds?: string[];
  projectId?: string | null;
  parentId?: string | null;
  dueDate?: string | null;
  estimate?: number | null;
  type?: string;
  sortOrder?: string;
}

function defaultStatus(statuses: WorkflowStatus[]): WorkflowStatus | undefined {
  return statuses.find((s) => s.category === 'unstarted') ?? statuses.find((s) => s.category === 'backlog') ?? statuses[0];
}

/** Creates an issue with a unique sequential identifier (transaction + rules getAfter check). */
export async function createIssue(ws: WorkspaceData, input: NewIssue): Promise<Issue> {
  const uid = auth.currentUser!.uid;
  const wsId = ws.workspace.id;
  const teamRef = doc(db, `workspaces/${wsId}/teams/${input.teamId}`);
  const issueRef = doc(collection(db, `workspaces/${wsId}/issues`));
  const status = (input.statusId && ws.statusById.get(input.statusId)) || defaultStatus(ws.statusesByTeam.get(input.teamId) ?? []);
  if (!status) throw new Error('This team has no workflow statuses');
  return runTransaction(db, async (tx) => {
    const team = await tx.get(teamRef);
    if (!team.exists()) throw new Error('Team not found');
    const number = (team.get('issueCounter') as number) + 1;
    const identifier = formatIdentifier(team.get('key') as string, number);
    const t = Date.now();
    const assignees = input.assigneeIds ?? [];
    const trans = statusTransitionPatch(
      { statusCategory: 'backlog', startedAt: null, completedAt: null, canceledAt: null, dueDate: input.dueDate ?? null, startDate: null },
      status.category,
      t,
      { statusName: status.name },
    );
    const issue = {
      id: issueRef.id,
      teamId: input.teamId,
      teamPrivate: team.get('private') === true,
      number,
      identifier,
      title: input.title.trim(),
      description: input.description ?? '',
      type: input.type ?? 'task',
      statusId: status.id,
      ...trans,
      priority: input.priority ?? 0,
      assigneeIds: assignees,
      labelIds: input.labelIds ?? [],
      projectId: input.projectId ?? null,
      milestoneId: null,
      cycleId: null,
      parentId: input.parentId ?? null,
      estimate: input.estimate ?? null,
      startDate: null,
      dueDate: input.dueDate ?? trans.dueDate ?? null,
      sortOrder: input.sortOrder ?? keyBetween(null, null),
      subscriberIds: [...new Set([uid, ...assignees])],
      customFields: {},
      recurrence: null,
      creatorId: uid,
      createdAt: t,
      updatedAt: t,
      archivedAt: null,
      deletedAt: null,
      draft: false,
      searchTokens: buildSearchTokens(input.title, identifier),
      schemaVersion: SCHEMA_VERSION,
      lastActorId: uid,
      lastVia: 'web',
    } satisfies Issue & Record<string, unknown>;
    tx.update(teamRef, { issueCounter: number });
    tx.set(issueRef, issue);
    return issue;
  });
}

export type IssuePatch = Partial<
  Pick<
    Issue,
    | 'title' | 'description' | 'type' | 'statusId' | 'priority' | 'assigneeIds' | 'labelIds' | 'projectId' | 'milestoneId'
    | 'cycleId' | 'parentId' | 'estimate' | 'startDate' | 'dueDate' | 'sortOrder' | 'subscriberIds' | 'archivedAt'
    | 'deletedAt' | 'customFields' | 'recurrence'
  >
>;

/**
 * Direct update; live queries pick it up at once:
 * listeners see the change instantly; on rejection the cache reverts and we rethrow.
 */
export async function updateIssue(ws: WorkspaceData, issue: Issue, patch: IssuePatch): Promise<void> {
  const uid = auth.currentUser!.uid;
  const t = Date.now();
  const data: Record<string, unknown> = { ...patch, updatedAt: t, lastActorId: uid, lastVia: 'web' };
  let started = false;
  if (patch.statusId && patch.statusId !== issue.statusId) {
    const s = ws.statusById.get(patch.statusId);
    // Assigned to someone else only: it isn't this person's to start. Nothing changes; ask them or take it over.
    if (s?.category === 'started' && issue.statusCategory !== 'started' && issue.assigneeIds.length && !issue.assigneeIds.includes(uid) && !patch.assigneeIds) {
      useStartTask.getState().offerBlocked(issue.id, patch.statusId);
      return;
    }
    if (s) {
      const prev = {
        ...issue,
        dueDate: patch.dueDate !== undefined ? patch.dueDate : issue.dueDate,
        startDate: patch.startDate !== undefined ? patch.startDate : issue.startDate,
      };
      Object.assign(data, statusTransitionPatch(prev, s.category, t, { statusName: s.name }));
    }
    // Into In progress from not started yet (In review is "started" too, so moving back from it doesn't count).
    started = s?.category === 'started' && issue.statusCategory !== 'started';
  }
  if (patch.title !== undefined) data.searchTokens = buildSearchTokens(patch.title, issue.identifier);
  if (patch.assigneeIds) data.subscriberIds = [...new Set([...issue.subscriberIds, ...patch.assigneeIds])].slice(0, 100);
  await updateDoc(doc(db, `workspaces/${ws.workspace.id}/issues/${issue.id}`), data);
  // Nobody on it: ask who should work on it (a person or their agent). Saying no puts the task back.
  if (started && !issue.assigneeIds.length && !patch.assigneeIds?.length) {
    useStartTask.getState().offerAssign(issue.id, issue.statusId);
    return;
  }
  // Only the desktop app can run an agent, and only for the person's own (or nobody's) task.
  if (started && desktop &&ws.can('agents.run') && (!issue.assigneeIds.length || issue.assigneeIds.includes(uid))) useStartTask.getState().offer(issue.id, issue.statusId);
}

export async function addComment(ws: WorkspaceData, issue: Issue, body: string): Promise<void> {
  const uid = auth.currentUser!.uid;
  const mentions = [...new Set([...body.matchAll(/@\[[^\]]{1,100}\]\(([A-Za-z0-9_-]{1,128})\)/g)].map((m) => m[1]!))]
    .filter((id) => ws.memberById.has(id))
    .slice(0, 50);
  const t = Date.now();
  const ref = doc(collection(db, `workspaces/${ws.workspace.id}/issues/${issue.id}/comments`));
  await addDocWithId(ref, {
    id: ref.id, issueId: issue.id, authorId: uid, via: 'web', body, mentions, reactions: {},
    createdAt: t, updatedAt: t, editedAt: null, deletedAt: null,
  } satisfies Comment & { via: string });
}

async function addDocWithId(ref: ReturnType<typeof doc>, data: Record<string, unknown>) {
  const { setDoc } = await import('@brainiac/localdb/client');
  await setDoc(ref, data);
}

export function useComments(wsId: string, issueId: string | undefined) {
  return useLiveQuery<Comment>(
    issueId ? query(collection(db, `workspaces/${wsId}/issues/${issueId}/comments`), orderBy('createdAt', 'asc'), limit(300)) : null,
    (id, d) => ({ ...(d as unknown as Comment), id }),
    [wsId, issueId],
  );
}

export interface ActivityItem {
  id: string;
  actorId: string;
  via: string;
  kind: string;
  field: string | null;
  from: unknown;
  to: unknown;
  createdAt: number;
}

export function useActivity(wsId: string, issueId: string | undefined) {
  return useLiveQuery<ActivityItem>(
    issueId ? query(collection(db, `workspaces/${wsId}/issues/${issueId}/activity`), orderBy('createdAt', 'desc'), limit(100)) : null,
    (id, d) => ({ ...(d as unknown as ActivityItem), id }),
    [wsId, issueId],
  );
}
