import { commentWebhookChange, projectWebhookChange, type Comment, type Issue, type Project } from '@brainiac/domain';
import { onDocumentCreated, onDocumentUpdated } from '../platform/events.js';
import { enqueue, onTaskDispatched } from '../platform/events.js';
import { db, REGION } from '../core/admin.js';
import { enqueueStandaloneWebhookChange } from '../webhooks/enqueue.js';
import { attemptWebhookDelivery } from '../webhooks/worker.js';

export const onWebhookCommentCreated = onDocumentCreated(
  { document: 'workspaces/{ws}/issues/{issueId}/comments/{commentId}', region: REGION, maxInstances: 3, retry: true },
  async ({ params: { ws, issueId, commentId }, id, data }) => {
    if (!data) return;
    const issue = (await db.doc(`workspaces/${ws}/issues/${issueId}`).get()).data() as Issue | undefined;
    if (!issue) return;
    const change = commentWebhookChange(commentId, issueId, issue, data.data() as Comment);
    if (change) await enqueueStandaloneWebhookChange(ws, id, data.createTime.toMillis(), change);
  },
);

export const onWebhookProjectUpdated = onDocumentUpdated(
  { document: 'workspaces/{ws}/projects/{projectId}', region: REGION, maxInstances: 3, retry: true },
  async ({ params: { ws, projectId }, id, data }) => {
    if (!data) return;
    const change = projectWebhookChange(projectId, data.before.data() as Project, data.after.data() as Project);
    if (change) await enqueueStandaloneWebhookChange(ws, id, data.after.updateTime.toMillis(), change);
  },
);

export const onWebhookDeliveryCreated = onDocumentCreated(
  { document: '_server/webhookDeliveries/items/{id}', region: REGION, maxInstances: 3, retry: true },
  async ({ params: { id } }) => {
    enqueue('deliverWebhook', { id }, id);
  },
);

export const deliverWebhook = onTaskDispatched<{ id: string }>(
  {
    region: REGION, maxInstances: 3, minInstances: 0, timeoutSeconds: 30,
    retryConfig: {
      // Six outbound attempts are enforced in database. Allow extra task invocations
      // for a transient database error or an expired processing lease.
      maxAttempts: 10, maxRetrySeconds: 7200, minBackoffSeconds: 120, maxBackoffSeconds: 1920, maxDoublings: 4,
    },
    rateLimits: { maxConcurrentDispatches: 20, maxDispatchesPerSecond: 10 },
  },
  async ({ data }) => {
    if (typeof data?.id !== 'string' || !/^[a-f0-9]{64}$/.test(data.id)) return;
    if (await attemptWebhookDelivery(data.id) === 'retry') throw new Error('Webhook delivery will retry');
  },
);
