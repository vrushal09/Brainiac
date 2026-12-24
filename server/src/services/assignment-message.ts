/**
 * Direct messages about a task, from the person who did it: assigning it tells the new person the main details;
 * later changes and comments tell the people on the task and those following it.
 */
import { assignmentMessage, changeMessage, commentMessage, dmChatId, memberCanSeeTeam, isRole, type Issue } from '@brainiac/domain';
import { db } from '../core/admin.js';
import { isWorkspacePaused } from '../core/authz.js';
import { postAutoMessage } from './chats.js';

type Assigned = Issue & { teamPrivate?: boolean; lastVia?: string; importedBacklog?: boolean; backfilledAt?: number };

/** A task created longer ago than this, arriving as new, is a restore or a backfill rather than someone assigning it. */
const FRESH_MS = 10 * 60_000;

export async function messageAssignees(ws: string, eventId: string, actorId: string, before: Assigned | undefined, after: Assigned | undefined) {
  if (!after || after.draft || after.archivedAt != null || after.deletedAt != null) return;
  // Imports and restores bring many old assignments at once: nobody is assigning anything.
  if (after.lastVia === 'import' || (before && before.backfilledAt !== after.backfilledAt)) return;
  if (!before && (after.importedBacklog || Date.now() - (after.createdAt ?? 0) > FRESH_MS)) return;
  // A draft that becomes a task is new to its assignees.
  const had = before && !before.draft ? before.assigneeIds ?? [] : [];
  const added = (after.assigneeIds ?? []).filter((id) => id !== actorId && !had.includes(id)).slice(0, 10);
  if (!added.length || await isWorkspacePaused(ws)) return;
  const [team, status] = await db.getAll(
    db.doc(`workspaces/${ws}/teams/${after.teamId}`), db.doc(`workspaces/${ws}/statuses/${after.statusId}`),
  );
  const body = assignmentMessage({
    workspaceId: ws, identifier: after.identifier, title: after.title, description: after.description ?? '',
    project: String(team!.get('name') ?? ''), status: String(status!.get('name') ?? ''), priority: after.priority, dueDate: after.dueDate ?? null,
  });
  await send(ws, actorId, after, added, eventId, body);
}

/** One direct message to each of them who can see the task. */
async function send(ws: string, actorId: string, issue: Assigned, to: string[], key: string, body: string) {
  if (!to.length) return;
  for (const member of await db.getAll(...to.map((id) => db.doc(`workspaces/${ws}/members/${id}`)))) {
    const d = member.data();
    if (!d || !isRole(d.role) || !memberCanSeeTeam({ role: d.role, teamIds: d.teamIds, deactivated: d.deactivated }, issue.teamId, issue.teamPrivate !== false)) continue;
    await postAutoMessage(ws, dmChatId(actorId, member.id), actorId, `${key}-${member.id}`, body);
  }
}

/** Everyone on the task or following it, without whoever did this. */
const followers = (issue: Assigned, actorId: string, extra: string[] = []) =>
  [...new Set([...extra, ...(issue.assigneeIds ?? []), ...(issue.subscriberIds ?? [])])]
    .filter((id) => typeof id === 'string' && id && id !== actorId).slice(0, 20);

/** Writes that are not a person changing a task. */
const NOT_A_PERSON = new Set(['import', 'automation', 'agent', 'integration', 'system', 'mcp']);
const hidden = (i: Assigned) => !!i.draft || i.archivedAt != null || i.deletedAt != null;

export async function messageChanges(ws: string, eventId: string, actorId: string, before: Assigned | undefined, after: Assigned | undefined) {
  if (!before || !after || hidden(before) || hidden(after)) return;
  if (NOT_A_PERSON.has(after.lastVia ?? '') || before.backfilledAt !== after.backfilledAt) return;
  const moved = before.statusId !== after.statusId;
  const priority = (before.priority ?? 0) !== (after.priority ?? 0);
  const due = (before.dueDate ?? null) !== (after.dueDate ?? null);
  const renamed = before.title !== after.title;
  const described = (before.description ?? '') !== (after.description ?? '');
  if (!moved && !priority && !due && !renamed && !described) return;
  // Someone just assigned gets the assignment message instead.
  const had = before.assigneeIds ?? [];
  const added = new Set((after.assigneeIds ?? []).filter((id) => !had.includes(id)));
  const to = followers(after, actorId).filter((id) => !added.has(id));
  if (!to.length || await isWorkspacePaused(ws)) return;
  const names = moved
    ? await db.getAll(db.doc(`workspaces/${ws}/statuses/${before.statusId}`), db.doc(`workspaces/${ws}/statuses/${after.statusId}`))
    : [];
  await send(ws, actorId, after, to, `${eventId}-changed`, changeMessage({
    workspaceId: ws, identifier: after.identifier, title: after.title,
    ...(moved ? { status: { from: String(names[0]!.get('name') ?? 'Unknown'), to: String(names[1]!.get('name') ?? 'Unknown') } } : {}),
    ...(priority ? { priority: after.priority ?? 0 } : {}), ...(due ? { dueDate: after.dueDate ?? null } : {}),
    ...(renamed ? { renamedFrom: before.title } : {}), description: described,
  }));
}

export async function messageComment(
  ws: string, eventId: string, issue: Assigned, comment: { authorId: string; body?: unknown; via?: unknown; deletedAt?: unknown; mentions?: unknown },
) {
  if (comment.deletedAt != null || hidden(issue) || NOT_A_PERSON.has(String(comment.via ?? ''))) return;
  const mentions = Array.isArray(comment.mentions) ? (comment.mentions as string[]).slice(0, 20) : [];
  const to = followers(issue, comment.authorId, mentions);
  if (!to.length || await isWorkspacePaused(ws)) return;
  await send(ws, comment.authorId, issue, to, `${eventId}-comment`, commentMessage({
    workspaceId: ws, identifier: issue.identifier, title: issue.title, body: String(comment.body ?? ''),
  }));
}
