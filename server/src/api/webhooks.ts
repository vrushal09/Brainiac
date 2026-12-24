import { idSchema, webhookCreateSchema, webhookUpdateSchema } from '@brainiac/domain';
import { z } from 'zod';
import type { Actor } from '../core/authz.js';
import { parse } from '../core/errors.js';
import {
  createWebhook, deleteWebhook, listWebhookDeliveries, listWebhooks, rotateWebhookSecret,
  updateWebhook, WEBHOOK_PERMISSION,
} from '../services/webhooks.js';
import { destinationUrl } from '../webhooks/transport.js';

const inputParams = z.strictObject({ workspaceId: idSchema });
const entityParams = inputParams.extend({ webhookId: idSchema });
const empty = z.strictObject({});
const deliveryQuery = z.strictObject({ limit: z.number().int().min(1).max(100).default(50) });
const base = '/workspaces/{workspaceId}/webhooks';
const entity = base + '/{webhookId}';
const createBody = webhookCreateSchema.extend({
  url: z.url().max(2048).refine((url) => destinationUrl(url) !== null, 'Use a public HTTPS webhook URL'),
});

interface Input {
  actor: Actor;
  path: { workspaceId: string; webhookId?: string };
  query: Record<string, unknown>;
  body: unknown;
}

interface Route {
  name: string;
  path: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  description: string;
  params: typeof inputParams | typeof entityParams;
  query: z.ZodObject;
  body: z.ZodObject;
  execute: (input: Input) => Promise<unknown>;
}

const routes: Route[] = [
  {
    name: 'createWebhook', path: base, method: 'POST', params: inputParams, query: empty,
    description: 'Create a webhook and return its secret once', body: webhookCreateSchema,
    execute: ({ actor, path, body }) => createWebhook(actor, path.workspaceId, parse(createBody, body)),
  },
  {
    name: 'listWebhooks', path: base, method: 'GET', params: inputParams, query: empty,
    description: 'List webhook subscriptions', body: empty,
    execute: ({ actor, path }) => listWebhooks(actor, path.workspaceId),
  },
  {
    name: 'updateWebhook', path: entity, method: 'PATCH', params: entityParams, query: empty,
    description: 'Update a webhook subscription', body: webhookUpdateSchema,
    execute: ({ actor, path, body }) => updateWebhook(actor, path.workspaceId, path.webhookId!, parse(webhookUpdateSchema, body)),
  },
  {
    name: 'deleteWebhook', path: entity, method: 'DELETE', params: entityParams, query: empty,
    description: 'Delete a webhook and its signing secret', body: empty,
    execute: ({ actor, path, body }) => {
      parse(empty, body);
      return deleteWebhook(actor, path.workspaceId, path.webhookId!);
    },
  },
  {
    name: 'rotateWebhookSecret', path: entity + '/rotate-secret', method: 'POST', params: entityParams, query: empty,
    description: 'Rotate a webhook signing secret and return it once', body: empty,
    execute: ({ actor, path, body }) => {
      parse(empty, body);
      return rotateWebhookSecret(actor, path.workspaceId, path.webhookId!);
    },
  },
  {
    name: 'listWebhookDeliveries', path: entity + '/deliveries', method: 'GET', params: entityParams, query: deliveryQuery,
    description: 'List recent webhook delivery summaries', body: empty,
    execute: ({ actor, path, query }) => listWebhookDeliveries(actor, path.workspaceId, path.webhookId!, parse(deliveryQuery, query).limit),
  },
];

export const webhookRoutes = routes.map((route) => ({
  ...route,
  permission: WEBHOOK_PERMISSION,
  test: new RegExp(`^/api/v1${route.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}/?$`),
}));
