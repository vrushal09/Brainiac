import type { Webhook, WebhookEvent } from '@brainiac/domain';
import { db, collectionRef } from '../core/admin.js';

export const MAX_WORKSPACE_WEBHOOKS = 25;
export const webhookCollection = (workspaceId: string) => db.collection(`workspaces/${workspaceId}/webhooks`);
export const webhookSecret = (id: string) => db.doc(`_server/webhookSecrets/items/${id}`);
export const webhookDeliveries = collectionRef('_server/webhookDeliveries/items');

export interface StoredWebhook extends Webhook {
  creatorMembershipGeneration: number;
}

export type WebhookDeliveryEvent = WebhookEvent | 'automation.run';

export interface WebhookDelivery {
  workspaceId: string;
  webhookId: string;
  webhookEnabledAt: number;
  event: WebhookDeliveryEvent;
  teamIds: string[];
  sourceEventId: string;
  webhookBody?: string;
  createdAt: number;
  completedAt: number | null;
  attempts: number;
  state: 'pending' | 'succeeded' | 'failed' | 'canceled';
  leaseUntil: number;
  statusCode: number | null;
  error: string | null;
}
