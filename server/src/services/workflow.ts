import { z } from 'zod';
import {
  blockedStatus, idSchema, MAX_CUSTOM_FIELDS, statusActionSchema, statusKey, statusTransitionPatch, workspaceStatuses,
  type CustomFieldDef, type Issue, type StatusCategory, type WorkflowStatus,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';

const deleteStatusInput = z.strictObject({ workspaceId: idSchema, statusId: idSchema, replacementId: idSchema });
const BATCH = 400;
const MAX_BATCHES_PER_CALL = 25; // 10,000 issues per call; the client repeats until `done`

/**
 * Deletes a workflow status after moving its issues (archived ones included) to a replacement in the
 * same team. Issues carry a copy of the status category, so the move updates that and the
 * started/completed/canceled timestamps like any status change. Bounded per call; returns
 * `done: false` when the caller should call again.
 */
/**
 * Gives teams made before Blocked existed that status, once: deleting it later sticks. Nothing else changes.
 */
export async function addBlockedStatuses() {
  for (const ws of (await db.collection('workspaces').limit(100).get()).docs) {
    for (const team of (await ws.ref.collection('teams').limit(200).get()).docs) {
      if (team.get('blockedStatusAdded')) continue;
      const statuses = await ws.ref.collection('statuses').where('teamId', '==', team.id).limit(100).get();
      if (!statuses.empty && !statuses.docs.some((s) => s.get('category') === 'blocked')) {
        const status = blockedStatus(`blocked-${team.id}`, team.id);
        await ws.ref.collection('statuses').doc(status.id).set(status);
      }
      await team.ref.update({ blockedStatusAdded: true });
    }
  }
}

const wsDoc = (workspaceId: string) => db.collection('workspaces').doc(workspaceId);
const allStatuses = async (workspaceId: string) =>
  (await wsDoc(workspaceId).collection('statuses').limit(1000).get()).docs.map((d) => ({ ...(d.data() as WorkflowStatus), id: d.id }));
const allTeams = async (workspaceId: string) => (await wsDoc(workspaceId).collection('teams').limit(200).get()).docs.map((d) => d.id);

/**
 * Gives every project the same statuses: the ones any of them has, with one colour and position each.
 * Nothing is removed and no issue moves.
 */
export async function unifyStatuses(workspaceId: string) {
  const statuses = await allStatuses(workspaceId);
  const shared = workspaceStatuses(statuses);
  const batch = db.batch();
  let writes = 0;
  for (const teamId of await allTeams(workspaceId)) {
    const own = statuses.filter((s) => s.teamId === teamId);
    for (const s of shared) {
      const copies = own.filter((o) => statusKey(o) === statusKey(s));
      if (!copies.length) {
        const ref = wsDoc(workspaceId).collection('statuses').doc();
        batch.set(ref, { ...s, id: ref.id, teamId });
        writes++;
      }
      for (const copy of copies) {
        if (copy.color === s.color && copy.position === s.position) continue;
        batch.update(wsDoc(workspaceId).collection('statuses').doc(copy.id), { color: s.color, position: s.position });
        writes++;
      }
    }
  }
  if (writes) await batch.commit();
}

export async function unifyAllStatuses() {
  for (const ws of (await db.collection('workspaces').limit(100).get()).docs) await unifyStatuses(ws.id);
}

/** Adds, renames, recolours, reorders or deletes a workspace status, in every project at once. */
export async function changeStatuses(actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const input = parse(statusActionSchema, raw);
  const { workspaceId } = input;
  await authorize(actor, workspaceId, 'workflows.manage');
  await unifyStatuses(workspaceId);
  const statuses = await allStatuses(workspaceId);
  const col = wsDoc(workspaceId).collection('statuses');
  const find = (id: string) => {
    const found = statuses.find((s) => s.id === id);
    if (!found) throw new AppError('not-found', 'Status not found');
    return found;
  };
  const copiesOf = (s: WorkflowStatus) => statuses.filter((o) => statusKey(o) === statusKey(s));
  const assertFree = (next: { name: string; category: StatusCategory }, self?: string) => {
    if (statusKey(next) !== self && statuses.some((s) => statusKey(s) === statusKey(next))) throw new AppError('already-exists', 'That status already exists');
  };

  if (input.action === 'delete') {
    const status = find(input.statusId);
    const replacement = find(input.replacementId);
    if (statusKey(status) === statusKey(replacement)) throw new AppError('invalid-argument', 'Choose a different status');
    for (const copy of copiesOf(status)) {
      const target = statuses.find((s) => s.teamId === copy.teamId && statusKey(s) === statusKey(replacement));
      if (!target) continue;
      let done = false;
      while (!done) ({ done } = await deleteStatus(actor, { workspaceId, statusId: copy.id, replacementId: target.id }));
    }
    return { ok: true };
  }

  const batch = db.batch();
  if (input.action === 'add') {
    assertFree(input);
    const shared = workspaceStatuses(statuses);
    const position = shared.length ? Math.max(...shared.map((s) => s.position)) + 1 : 0;
    for (const teamId of await allTeams(workspaceId)) {
      const ref = col.doc();
      batch.set(ref, { id: ref.id, teamId, name: input.name, category: input.category, color: input.color, position, description: '' });
    }
  } else if (input.action === 'update') {
    const status = find(input.statusId);
    if (input.name) assertFree({ name: input.name, category: status.category }, statusKey(status));
    const patch = { ...(input.name ? { name: input.name } : {}), ...(input.color ? { color: input.color } : {}) };
    if (Object.keys(patch).length) for (const copy of copiesOf(status)) batch.update(col.doc(copy.id), patch);
  } else {
    input.statusIds.forEach((id, position) => {
      for (const copy of copiesOf(find(id))) batch.update(col.doc(copy.id), { position });
    });
  }
  await batch.commit();
  await audit(workspaceId, actor, `status.${input.action}`, 'status', 'statusId' in input ? input.statusId : workspaceId, {});
  return { ok: true };
}

/** Active custom field definitions, ordered by position (bounded by MAX_CUSTOM_FIELDS plus archived slack). */
export async function listFields(actor: Actor, workspaceId: string) {
  await authorize(actor, workspaceId, 'workspace.read');
  const snap = await db.collection('workspaces').doc(workspaceId).collection('fields').limit(MAX_CUSTOM_FIELDS * 4).get();
  return snap.docs
    .map((d) => ({ ...(d.data() as CustomFieldDef), id: d.id }))
    .filter((d) => !d.archivedAt)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    .map(({ id, name, description, type, options, teamIds, position }) => ({ id, name, description, type, options, teamIds, position }));
}

export async function deleteStatus(actor: Actor, raw: unknown): Promise<{ moved: number; done: boolean }> {
  const { workspaceId, statusId, replacementId } = parse(deleteStatusInput, raw);
  await authorize(actor, workspaceId, 'workflows.manage');
  if (statusId === replacementId) throw new AppError('invalid-argument', 'Choose a different status');
  const ws = db.collection('workspaces').doc(workspaceId);
  const [status, replacement] = await db.getAll(ws.collection('statuses').doc(statusId), ws.collection('statuses').doc(replacementId));
  if (!status?.exists) throw new AppError('not-found', 'Status not found');
  if (!replacement?.exists || replacement.get('teamId') !== status.get('teamId')) {
    throw new AppError('invalid-argument', 'The replacement must be a status of the same team');
  }
  const teamId = status.get('teamId') as string;
  const remaining = await ws.collection('statuses').where('teamId', '==', teamId).limit(2).get();
  if (remaining.size < 2) throw new AppError('failed-precondition', 'A team needs at least one status');
  const category = replacement.get('category') as StatusCategory;
  const replacementName = replacement.get('name') as string | undefined;

  let moved = 0;
  for (let i = 0; i < MAX_BATCHES_PER_CALL; i++) {
    const page = await ws.collection('issues').where('teamId', '==', teamId).where('statusId', '==', statusId).limit(BATCH).get();
    if (page.empty) {
      await status.ref.delete();
      await audit(workspaceId, actor, 'status.deleted', 'status', statusId, { teamId, replacementId, moved });
      return { moved, done: true };
    }
    const batch = db.batch();
    const t = now();
    for (const doc of page.docs) {
      const issue = doc.data() as Issue;
      batch.update(doc.ref, {
        statusId: replacementId,
        ...statusTransitionPatch(issue, category, t, { statusName: replacementName }),
        updatedAt: t, lastActorId: actor.uid, lastVia: actor.via,
      });
    }
    await batch.commit();
    moved += page.size;
  }
  return { moved, done: false };
}
