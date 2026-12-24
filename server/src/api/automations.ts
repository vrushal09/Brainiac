import { automationActionSchema, automationCreateSchema, automationSchema, automationTestSchema, automationUpdateSchema, idSchema } from '@brainiac/domain';
import { z } from 'zod';
import { now } from '../core/admin.js';
import type { Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import {
  AUTOMATION_PERMISSION, createAutomation, deleteAutomation, getAutomation, listAutomationRuns,
  listAutomations, takeOverAutomation, testAutomation, updateAutomation,
} from '../services/automations.js';

const workspace = z.strictObject({ workspaceId: idSchema });
const entity = workspace.extend({ automationId: idSchema });
const empty = z.strictObject({});
const runSchema = z.strictObject({
  id: idSchema, at: z.number().int(), issueId: idSchema, actions: z.array(automationActionSchema), error: z.string().optional(),
});
const testResult = z.strictObject({ actions: z.array(automationActionSchema) });
const runQuery = z.strictObject({ limit: z.number().int().min(1).max(100).default(50) });
const base = '/workspaces/{workspaceId}/automations';
const item = base + '/{automationId}';

interface Route {
  name: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  description: string;
  params: typeof workspace | typeof entity;
  query: z.ZodObject;
  body: z.ZodType;
  success: '200' | '201';
  idempotent?: boolean;
  readOnlyPreview?: boolean;
  response: z.ZodType;
  execute: (input: {
    actor: Actor;
    path: { workspaceId: string; automationId?: string };
    query: Record<string, unknown>;
    body: unknown;
  }) => Promise<unknown>;
}

const routes: Route[] = [
  {
    name: 'listAutomations', method: 'GET', path: base, description: 'List workspace automations',
    params: workspace, query: empty, body: empty, success: '200', response: z.array(automationSchema),
    execute: ({ actor, path }) => listAutomations(actor, path.workspaceId),
  },
  {
    name: 'createAutomation', method: 'POST', path: base, description: 'Create a workspace automation',
    params: workspace, query: empty, body: automationCreateSchema, success: '201', idempotent: true, response: automationSchema,
    execute: ({ actor, path, body }) => createAutomation(actor, path.workspaceId, body),
  },
  {
    name: 'getAutomation', method: 'GET', path: item, description: 'Get an automation',
    params: entity, query: empty, body: empty, success: '200', response: automationSchema,
    execute: ({ actor, path }) => getAutomation(actor, path.workspaceId, path.automationId!),
  },
  {
    name: 'updateAutomation', method: 'PATCH', path: item, description: 'Edit, enable, or disable an automation',
    params: entity, query: empty, body: automationUpdateSchema, success: '200', idempotent: true, response: automationSchema,
    execute: ({ actor, path, body }) => updateAutomation(actor, path.workspaceId, path.automationId!, body),
  },
  {
    name: 'takeOverAutomation', method: 'POST', path: item + '/take-over', description: 'Make an automation run on your PC instead of its maker\'s',
    params: entity, query: empty, body: empty, success: '200', response: automationSchema,
    execute: ({ actor, path }) => takeOverAutomation(actor, path.workspaceId, path.automationId!),
  },
  {
    name: 'deleteAutomation', method: 'DELETE', path: item, description: 'Delete an automation',
    params: entity, query: empty, body: empty, success: '200',
    response: z.strictObject({ id: idSchema, deleted: z.literal(true) }),
    execute: ({ actor, path }) => deleteAutomation(actor, path.workspaceId, path.automationId!),
  },
  {
    name: 'listAutomationRuns', method: 'GET', path: item + '/runs', description: 'List recent automation runs',
    params: entity, query: runQuery, body: empty, success: '200', response: z.array(runSchema),
    execute: ({ actor, path, query }) => listAutomationRuns(actor, path.workspaceId, path.automationId!, parse(runQuery, query).limit),
  },
  {
    name: 'testAutomation', method: 'POST', path: item + '/test', description: 'Preview planned actions without executing them',
    params: entity, query: empty, body: automationTestSchema, success: '200', readOnlyPreview: true, response: testResult,
    execute: ({ actor, path, body }) => testAutomation(actor, path.workspaceId, path.automationId!, parse(automationTestSchema, body)),
  },
];

export const automationRoutes = routes.map((route) => ({
  ...route,
  permission: AUTOMATION_PERMISSION,
  test: new RegExp(`^/api/v1${route.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}/?$`),
}));

// Read-only previews avoid database quota and token-usage writes. Keep a bounded
// fixed-window limiter in each API instance for this route.
const previewCounts = new Map<string, number>();
let previewMinute = -1;

export function rateLimitAutomationPreview(identity: string) {
  const minute = Math.floor(now() / 60_000);
  if (minute !== previewMinute) {
    previewCounts.clear();
    previewMinute = minute;
  }
  const count = previewCounts.get(identity);
  if ((count ?? 0) >= 120 || (count === undefined && previewCounts.size >= 10_000)) {
    throw new AppError('resource-exhausted', 'Automation preview rate limit exceeded');
  }
  previewCounts.set(identity, (count ?? 0) + 1);
}
