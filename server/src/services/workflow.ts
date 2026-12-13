import { z } from 'zod';
import { blockedStatus, idSchema, MAX_CUSTOM_FIELDS, statusTransitionPatch, type CustomFieldDef, type Issue, type StatusCategory } from '@yg/domain';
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
        ...statusTransitionPatch(issue, category, t),
        updatedAt: t, lastActorId: actor.uid, lastVia: actor.via,
      });
    }
    await batch.commit();
    moved += page.size;
  }
  return { moved, done: false };
}
