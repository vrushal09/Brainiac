import type { DocumentSnapshot, Transaction } from '@brainiac/localdb/admin';
import { FieldValue } from '@brainiac/localdb/admin';
import {
  atLeast, automationCreateSchema, automationSchema, automationTestSchema, automationUpdateSchema, evaluateAutomation,
  MAX_WORKSPACE_AUTOMATIONS, type Automation, type AutomationEvent,
} from '@brainiac/domain';
import { z } from 'zod';
import { db, now } from '../core/admin.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { getIssueRef } from './issues.js';

export const AUTOMATION_PERMISSION = 'automations.manage' as const;
export const automationCollection = (ws: string) => db.collection(`workspaces/${ws}/automations`);

export async function authorizeAutomationAdmin(actor: Actor, ws: string, tx?: Transaction) {
  const ctx = await authorize(actor, ws, AUTOMATION_PERMISSION, tx);
  if (!atLeast(ctx.role, 'admin')) throw new AppError('permission-denied', 'Workspace admin required');
  return ctx;
}

const storedAutomationSchema = automationSchema.extend({
  rateWindow: z.number().int().optional(),
  rateCount: z.number().int().optional(),
  creatorMembershipGeneration: z.number().int().nonnegative(),
});

export function storedAutomation(snap: DocumentSnapshot) {
  const parsed = storedAutomationSchema.safeParse(snap.exists ? { ...snap.data(), id: snap.id } : undefined);
  return parsed.success ? parsed.data : undefined;
}

export function automationCreatorRef(ws: string, id: string) {
  return db.doc(`_server/automationCreators/workspaces/${ws}/rules/${id}`);
}

function publicAutomation(snap: DocumentSnapshot): Automation {
  const automation = storedAutomation(snap);
  if (!automation) throw new AppError('not-found', 'Automation not found');
  const { rateWindow: _window, rateCount: _count, creatorMembershipGeneration: _generation, ...value } = automation;
  return value;
}

async function validateReferences(
  tx: Transaction, ws: string, input: { teamIds?: string[] | null; actions?: Automation['actions'] },
) {
  const teamRefs = (input.teamIds ?? []).map((id) => db.doc(`workspaces/${ws}/teams/${id}`));
  const hooks = new Set(input.actions?.flatMap((action) => action.type === 'send_webhook' ? [action.webhookId] : []));
  const hookRefs = [...hooks].map((id) => db.doc(`workspaces/${ws}/webhooks/${id}`));
  const refs = [...teamRefs, ...hookRefs];
  if (refs.length && (await tx.getAll(...refs)).some((snap) => !snap.exists)) {
    throw new AppError('invalid-argument', 'Unknown team or webhook in this workspace');
  }
}

export async function createAutomation(actor: Actor, ws: string, raw: unknown): Promise<Automation> {
  const { teamIds, ...input } = parse(automationCreateSchema, raw);
  const collection = automationCollection(ws);
  const ref = collection.doc();
  return db.runTransaction(async (tx) => {
    const ctx = await authorizeAutomationAdmin(actor, ws, tx);
    // Lock the workspace document as well as scanning the capped collection. Even concurrent
    // creates into an initially empty collection must serialize.
    const workspace = collection.parent!;
    const exists = await tx.get(workspace);
    if (!exists.exists) throw new AppError('not-found', 'Workspace not found');
    const existing = await tx.get(collection.limit(MAX_WORKSPACE_AUTOMATIONS));
    if (existing.size >= MAX_WORKSPACE_AUTOMATIONS) throw new AppError('resource-exhausted', 'Workspace automation limit reached');
    await validateReferences(tx, ws, { ...input, teamIds });
    const at = now();
    const automation = {
      ...input, ...(teamIds ? { teamIds } : {}), id: ref.id, createdBy: actor.uid,
      createdAt: at, updatedAt: at, runCount: 0, lastRunAt: null,
    };
    tx.update(workspace, { automationRevision: FieldValue.increment(1) });
    const generation = ctx.member.membershipGeneration ?? 0;
    tx.create(ref, { ...automation, creatorMembershipGeneration: generation });
    // Earlier rules let admins write the reserved automation path directly.
    // Only definitions registered by the server may execute with a creator's authority.
    tx.create(automationCreatorRef(ws, ref.id), { uid: actor.uid, generation });
    return automation;
  });
}

export async function listAutomations(actor: Actor, ws: string) {
  await authorizeAutomationAdmin(actor, ws);
  return (await automationCollection(ws).limit(MAX_WORKSPACE_AUTOMATIONS).get()).docs
    .filter((doc) => storedAutomation(doc)).map(publicAutomation);
}

export async function getAutomation(actor: Actor, ws: string, id: string) {
  await authorizeAutomationAdmin(actor, ws);
  return publicAutomation(await automationCollection(ws).doc(id).get());
}

export async function updateAutomation(actor: Actor, ws: string, id: string, raw: unknown) {
  const input = parse(automationUpdateSchema, raw);
  const ref = automationCollection(ws).doc(id);
  return db.runTransaction(async (tx) => {
    await authorizeAutomationAdmin(actor, ws, tx);
    const current = publicAutomation(await tx.get(ref));
    await validateReferences(tx, ws, input);
    const { teamIds, ...fields } = input;
    const updated = { ...current, ...fields, updatedAt: now() };
    if (teamIds === null) delete updated.teamIds;
    if (teamIds) updated.teamIds = teamIds;
    tx.update(ref, { ...fields, ...(teamIds !== undefined ? { teamIds: teamIds ?? FieldValue.delete() } : {}), updatedAt: updated.updatedAt });
    return updated;
  });
}

/**
 * In a team an automation runs on the PC of the admin it is recorded under. Any admin can take it over (when its
 * maker is away or has left): from then on it runs on their PC and stops running on the old one.
 */
export async function takeOverAutomation(actor: Actor, ws: string, id: string) {
  const ref = automationCollection(ws).doc(id);
  return db.runTransaction(async (tx) => {
    const ctx = await authorizeAutomationAdmin(actor, ws, tx);
    const current = publicAutomation(await tx.get(ref));
    const generation = ctx.member.membershipGeneration ?? 0;
    const updatedAt = now();
    tx.update(ref, { createdBy: actor.uid, creatorMembershipGeneration: generation, updatedAt });
    tx.set(automationCreatorRef(ws, id), { uid: actor.uid, generation });
    return { ...current, createdBy: actor.uid, updatedAt };
  });
}

export async function deleteAutomation(actor: Actor, ws: string, id: string) {
  const ref = automationCollection(ws).doc(id);
  return db.runTransaction(async (tx) => {
    await authorizeAutomationAdmin(actor, ws, tx);
    if (!(await tx.get(ref)).exists) throw new AppError('not-found', 'Automation not found');
    tx.delete(ref);
    tx.delete(automationCreatorRef(ws, id));
    return { id, deleted: true };
  });
}

export async function listAutomationRuns(actor: Actor, ws: string, id: string, limit: number) {
  const automation = await getAutomation(actor, ws, id);
  const runs = await automationCollection(ws).doc(automation.id).collection('runs')
    .where('at', '>', now() - AUTOMATION_RUN_RETENTION_MS).orderBy('at', 'desc').limit(limit).get();
  return runs.docs.map((snap) => {
    const { automationRunExpireAt: _ttl, ...run } = snap.data();
    return { ...run, id: snap.id };
  });
}

export const AUTOMATION_RUN_RETENTION_MS = 30 * 86_400_000;

export async function testAutomation(actor: Actor, ws: string, id: string, raw: z.input<typeof automationTestSchema>) {
  const ctx = await authorizeAutomationAdmin(actor, ws);
  const automation = publicAutomation(await automationCollection(ws).doc(id).get());
  const input = parse(automationTestSchema, raw);
  const { issue } = await getIssueRef(ctx, input.issueId);
  const day = input.day ?? new Date(now()).toISOString().slice(0, 10);
  let event: AutomationEvent = { type: 'preview', day };
  if (automation.trigger.type === 'issue.due_soon') event = { type: 'issue.due_soon', day };
  else if (automation.trigger.type === 'comment.created') event = { type: 'comment.created' };
  else if (input.before) event = { type: 'issue.written' };
  return { actions: evaluateAutomation({ ...automation, enabled: true }, event, input.before && { ...issue, ...input.before }, issue) };
}
