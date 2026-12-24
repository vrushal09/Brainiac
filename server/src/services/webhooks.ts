import { randomBytes } from 'node:crypto';
import { FieldValue, type Transaction } from '@brainiac/localdb/admin';
import type { WebhookCreate, WebhookUpdate } from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { destinationUrl } from '../webhooks/transport.js';
import {
  MAX_WORKSPACE_WEBHOOKS, webhookCollection, webhookDeliveries, webhookSecret,
  type StoredWebhook, type WebhookDelivery,
} from '../webhooks/store.js';

export const WEBHOOK_PERMISSION = 'webhooks.manage';

const capacity = (ws: string) => db.doc(`_server/webhookLimits/workspaces/${ws}`);
const newSecret = () => randomBytes(32).toString('base64url');

function publicWebhook(stored: StoredWebhook) {
  const { creatorMembershipGeneration: _generation, ...webhook } = stored;
  return webhook;
}

export function auditWebhook(
  tx: Transaction, ws: string, actor: Actor, action: string, webhookId: string, metadata: Record<string, unknown> = {},
) {
  const ref = db.collection(`workspaces/${ws}/auditLogs`).doc();
  tx.create(ref, {
    id: ref.id, actorId: actor.uid, via: actor.via, tokenId: actor.token?.id ?? null,
    action, targetType: 'webhook', targetId: webhookId, metadata, createdAt: now(),
  });
}

async function checkTeams(tx: Transaction, ws: string, ids?: string[] | null) {
  if (!ids?.length) return;
  const teams = await tx.getAll(...ids.map((id) => db.doc(`workspaces/${ws}/teams/${id}`)));
  if (teams.some((team) => !team.exists)) throw new AppError('not-found', 'Webhook team not found');
}

export async function createWebhook(actor: Actor, ws: string, input: WebhookCreate) {
  const ref = webhookCollection(ws).doc();
  const secret = newSecret();
  return db.runTransaction(async (tx) => {
    const ctx = await authorize(actor, ws, WEBHOOK_PERMISSION, tx);
    const url = destinationUrl(input.url);
    if (!url) throw new AppError('invalid-argument', 'Use a public HTTPS webhook URL');
    await checkTeams(tx, ws, input.teamIds);
    const countRef = capacity(ws);
    const count = (await tx.get(countRef)).get('count') as number | undefined ?? 0;
    if (count >= MAX_WORKSPACE_WEBHOOKS) throw new AppError('failed-precondition', 'Workspace webhook limit reached');
    const time = now();
    const webhook: StoredWebhook = {
      id: ref.id, ...input, url: url.href, enabled: true, createdBy: actor.uid,
      creatorMembershipGeneration: ctx.member.membershipGeneration ?? 0,
      createdAt: time, updatedAt: time, enabledAt: time, disabledAt: null, consecutiveFailures: 0,
    };
    tx.set(countRef, { count: count + 1 });
    tx.create(ref, webhook);
    tx.create(webhookSecret(ref.id), { workspaceId: ws, secret });
    auditWebhook(tx, ws, actor, 'webhook.created', ref.id);
    return { ...publicWebhook(webhook), secret };
  });
}

export async function listWebhooks(actor: Actor, ws: string) {
  await authorize(actor, ws, WEBHOOK_PERMISSION);
  const hooks = await webhookCollection(ws).limit(MAX_WORKSPACE_WEBHOOKS).get();
  return hooks.docs.map((doc) => publicWebhook(doc.data() as StoredWebhook));
}

async function readWebhook(actor: Actor, ws: string, id: string, tx?: Transaction) {
  await authorize(actor, ws, WEBHOOK_PERMISSION, tx);
  const ref = webhookCollection(ws).doc(id);
  const snap = await (tx ? tx.get(ref) : ref.get());
  if (!snap.exists) throw new AppError('not-found', 'Webhook not found');
  return { ref, current: snap.data() as StoredWebhook };
}

export async function updateWebhook(actor: Actor, ws: string, id: string, input: WebhookUpdate) {
  return db.runTransaction(async (tx) => {
    const { ref, current } = await readWebhook(actor, ws, id, tx);
    await checkTeams(tx, ws, input.teamIds);
    const time = now();
    const updated = { ...current, updatedAt: time };
    if (input.events !== undefined) updated.events = input.events;
    if (input.teamIds === null) delete updated.teamIds;
    else if (input.teamIds !== undefined) updated.teamIds = input.teamIds;
    if (input.enabled !== undefined && input.enabled !== current.enabled) {
      updated.enabled = input.enabled;
      updated.disabledAt = input.enabled ? null : time;
      if (input.enabled) {
        updated.enabledAt = Math.max(time, current.enabledAt + 1);
        updated.consecutiveFailures = 0;
      }
    }
    tx.set(ref, updated);
    auditWebhook(tx, ws, actor, 'webhook.updated', id);
    return publicWebhook(updated);
  });
}

export async function deleteWebhook(actor: Actor, ws: string, id: string) {
  return db.runTransaction(async (tx) => {
    const { ref } = await readWebhook(actor, ws, id, tx);
    tx.delete(ref);
    tx.delete(webhookSecret(id));
    tx.update(capacity(ws), { count: FieldValue.increment(-1) });
    auditWebhook(tx, ws, actor, 'webhook.deleted', id);
    return { id, deleted: true };
  });
}

export async function rotateWebhookSecret(actor: Actor, ws: string, id: string) {
  const secret = newSecret();
  return db.runTransaction(async (tx) => {
    const { ref } = await readWebhook(actor, ws, id, tx);
    tx.set(webhookSecret(id), { workspaceId: ws, secret });
    tx.update(ref, { updatedAt: now() });
    auditWebhook(tx, ws, actor, 'webhook.secret_rotated', id);
    return { id, secret };
  });
}

export async function listWebhookDeliveries(actor: Actor, ws: string, id: string, limit: number) {
  await readWebhook(actor, ws, id);
  const snapshot = await webhookDeliveries.where('workspaceId', '==', ws).where('webhookId', '==', id)
    .orderBy('createdAt', 'desc').limit(limit)
    .select('event', 'sourceEventId', 'createdAt', 'completedAt', 'attempts', 'state', 'statusCode', 'error').get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() as Pick<WebhookDelivery,
    'event' | 'sourceEventId' | 'createdAt' | 'completedAt' | 'attempts' | 'state' | 'statusCode' | 'error'> }));
}
