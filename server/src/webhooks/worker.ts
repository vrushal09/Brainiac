import { FieldValue, type DocumentReference, type Transaction } from '@brainiac/localdb/admin';
import { MAX_WEBHOOK_ATTEMPTS, WEBHOOK_FAILURE_LIMIT, webhookMatches, webhookTeamMatches } from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { authorize, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { auditWebhook, WEBHOOK_PERMISSION } from '../services/webhooks.js';
import { webhookCollection, webhookDeliveries, webhookSecret, type StoredWebhook, type WebhookDelivery } from './store.js';
import { sendWebhook, type DeliveryResult, type WebhookResolver } from './transport.js';

type Outcome = 'retry' | 'done';
type TerminalState = Exclude<WebhookDelivery['state'], 'pending'>;
const system: Actor = { uid: 'system', via: 'system', email: null };
const leaseMs = 45_000;

function eligible(hook: StoredWebhook | undefined, job: WebhookDelivery): hook is StoredWebhook {
  if (!hook?.enabled || hook.enabledAt !== job.webhookEnabledAt) return false;
  const { event, teamIds } = job;
  return event === 'automation.run'
    ? webhookTeamMatches(hook.teamIds, teamIds)
    : webhookMatches(hook, { event, teamIds });
}

function finish(
  tx: Transaction, ref: DocumentReference, state: TerminalState, error: string | null, statusCode: number | null = null,
) {
  tx.update(ref, {
    state, error, statusCode, completedAt: now(), leaseUntil: 0, webhookBody: FieldValue.delete(),
  });
}

function countOutcome(
  tx: Transaction, ws: string, ref: DocumentReference, hook: StoredWebhook, delivered: boolean,
) {
  if (delivered) {
    if (hook.consecutiveFailures) tx.update(ref, { consecutiveFailures: 0 });
    return;
  }
  const failures = hook.consecutiveFailures + 1;
  if (failures >= WEBHOOK_FAILURE_LIMIT) {
    const time = now();
    tx.update(ref, { consecutiveFailures: failures, enabled: false, updatedAt: time, disabledAt: time });
    auditWebhook(tx, ws, system, 'webhook.auto_disabled', ref.id, { consecutiveFailures: failures });
  } else {
    tx.update(ref, { consecutiveFailures: failures });
  }
}

export async function attemptWebhookDelivery(id: string, resolve?: WebhookResolver): Promise<Outcome> {
  const ref = webhookDeliveries.doc(id);
  const claim = await db.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data() as WebhookDelivery | undefined;
    if (!job || job.state !== 'pending') return { outcome: 'done' } as const;
    if (job.leaseUntil > now()) return { outcome: 'retry' } as const;
    const hookRef = webhookCollection(job.workspaceId).doc(job.webhookId);
    const hook = (await tx.get(hookRef)).data() as StoredWebhook | undefined;
    if (!eligible(hook, job)) {
      finish(tx, ref, 'canceled', 'subscription_changed');
      return { outcome: 'done' } as const;
    }
    // A subscription can export private team and project data only while its creator
    // retains permission in the same membership that created it.
    let ctx: WorkspaceContext | undefined;
    try {
      ctx = await authorize({ uid: hook.createdBy, via: 'integration', email: null }, job.workspaceId, WEBHOOK_PERMISSION, tx);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'permission-denied') throw error;
    }
    if (!ctx || (ctx.member.membershipGeneration ?? 0) !== hook.creatorMembershipGeneration) {
      finish(tx, ref, 'canceled', 'creator_access_revoked');
      return { outcome: 'done' } as const;
    }
    const secretDoc = await tx.get(webhookSecret(job.webhookId));
    const secret = secretDoc.get('secret') as string | undefined;
    if (!secret || secretDoc.get('workspaceId') !== job.workspaceId || !job.webhookBody) {
      finish(tx, ref, 'failed', 'missing_delivery_data');
      countOutcome(tx, job.workspaceId, hookRef, hook, false);
      return { outcome: 'done' } as const;
    }
    if (job.attempts >= MAX_WEBHOOK_ATTEMPTS) {
      finish(tx, ref, 'failed', 'attempt_interrupted');
      countOutcome(tx, job.workspaceId, hookRef, hook, false);
      return { outcome: 'done' } as const;
    }
    const attempt = job.attempts + 1;
    tx.update(ref, { attempts: attempt, leaseUntil: now() + leaseMs });
    return { secret, body: job.webhookBody, hookRef, url: hook.url, attempt } as const;
  });
  if (claim.outcome !== undefined) return claim.outcome;

  const result: DeliveryResult = await sendWebhook(claim.url, claim.secret, claim.body, resolve);
  return db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as WebhookDelivery | undefined;
    if (!current || current.state !== 'pending' || current.attempts !== claim.attempt) return 'done';
    const hook = (await tx.get(claim.hookRef)).data() as StoredWebhook | undefined;
    if (!eligible(hook, current)) {
      finish(tx, ref, 'canceled', 'subscription_changed', result.statusCode);
      return 'done';
    }
    const delivered = result.error === null;
    const permanentFailure = result.error === 'blocked_destination' || result.error === 'payload_too_large';
    if (delivered || permanentFailure || claim.attempt >= MAX_WEBHOOK_ATTEMPTS) {
      finish(tx, ref, delivered ? 'succeeded' : 'failed', result.error, result.statusCode);
      countOutcome(tx, current.workspaceId, claim.hookRef, hook, delivered);
      return 'done';
    }
    tx.update(ref, { leaseUntil: 0, statusCode: result.statusCode, error: result.error });
    return 'retry';
  });
}
