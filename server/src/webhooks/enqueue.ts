import { createHash } from 'node:crypto';
import type { Transaction, WriteBatch } from '@brainiac/localdb/admin';
import { webhookBody, webhookMatches, type WebhookChange } from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { MAX_WORKSPACE_WEBHOOKS, webhookCollection, webhookDeliveries, type StoredWebhook, type WebhookDeliveryEvent } from './store.js';

function hash(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Append jobs to the caller's idempotent source-event batch. */
export async function enqueueWebhookChanges(
  batch: WriteBatch, ws: string, sourceEventId: string, occurredAt: number, changes: WebhookChange[],
) {
  if (changes.length === 0) return 0;
  const hooks = await webhookCollection(ws).where('enabled', '==', true).limit(MAX_WORKSPACE_WEBHOOKS).get();
  let queued = 0;
  for (const change of changes) {
    for (const doc of hooks.docs) {
      const hook = doc.data() as StoredWebhook;
      if (hook.enabledAt > occurredAt || !webhookMatches(hook, change)) continue;
      appendWebhookJob(batch, ws, doc.id, hook, sourceEventId, occurredAt, change);
      queued++;
    }
  }
  return queued;
}

type DeliveryChange = Omit<WebhookChange, 'event'> & { event: WebhookDeliveryEvent };

function appendWebhookJob(
  writes: WriteBatch | Transaction, ws: string, webhookId: string, hook: StoredWebhook,
  sourceEventId: string, occurredAt: number, change: DeliveryChange,
) {
  const createdAt = now();
  const id = hash([ws, webhookId, sourceEventId, change.event]);
  writes.create(webhookDeliveries.doc(id), {
    workspaceId: ws, webhookId, webhookEnabledAt: hook.enabledAt,
    event: change.event, teamIds: change.teamIds, sourceEventId,
    webhookBody: webhookBody(sourceEventId, ws, occurredAt, change),
    createdAt, expireAt: new Date(createdAt + 7 * 86_400_000),
    state: 'pending', attempts: 0, leaseUntil: 0, completedAt: null, statusCode: null, error: null,
  });
}

export function enqueueAutomationWebhook(
  tx: Transaction, ws: string, webhookId: string, hook: StoredWebhook, runId: string, at: number,
  teamId: string, data: Record<string, unknown>,
) {
  appendWebhookJob(tx, ws, webhookId, hook, runId, at, { event: 'automation.run', teamIds: [teamId], data });
}

export async function enqueueStandaloneWebhookChange(
  ws: string, sourceEventId: string, occurredAt: number, change: WebhookChange,
) {
  const marker = db.doc(`_server/webhookEvents/processed/${hash([ws, sourceEventId, change.event])}`);
  if ((await marker.get()).exists) return;
  const batch = db.batch();
  if (!(await enqueueWebhookChanges(batch, ws, sourceEventId, occurredAt, [change]))) return;
  batch.create(marker, { expireAt: new Date(now() + 7 * 86_400_000) });
  try {
    await batch.commit();
  } catch (error) {
    if ((error as { code?: number }).code !== 6) throw error;
  }
}
