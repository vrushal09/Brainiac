import { LEGACY } from '@brainiac/domain';
import { operationEntries, type Result } from '@brainiac/mcp';
import { onRequest, type Request, type Response } from '../platform/https.js';
import type { ZodType } from 'zod';
import { REGION } from '../core/admin.js';
import { authorize } from '../core/authz.js';
import { AppError, HTTP_STATUS, parse } from '../core/errors.js';
import { rateLimit, rateLimitClient, recordAuthFailure } from '../core/ratelimit.js';
import { allowedOrigins, authenticate, rateIdentity } from './auth.js';
import { idempotentWrite } from './idempotent-write.js';
import { requireApproval } from '../mcp/approvals.js';
import { buildOpenApi } from './openapi.js';
import { authorizeReplay, serviceClient } from './operations.js';
import { portabilityRoutes } from './portability.js';
import { authorizeAutomationAdmin, getAutomation } from '../services/automations.js';
import { automationRoutes, rateLimitAutomationPreview } from './automations.js';
import { attachmentRoutes, type Path as AttachmentPath } from './attachments.js';
import { webhookRoutes } from './webhooks.js';
import { isRunnerPath, runnerHandler } from './runner.js';

const fromMcp = (req: { get(name: string): string | undefined }) => (req.get('X-Brainiac-Agent') ?? req.get(LEGACY.agentHeader)) === 'mcp';

const prefix = '/api/v1';
const endpoints = operationEntries().map(([operation, route]) => ({
  operation, route,
  test: new RegExp(`^${prefix}${route.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}/?$`),
}));

function decodeParams(params: Record<string, string>) {
  try {
    return Object.fromEntries(Object.entries(params).map(([name, value]) => [name, decodeURIComponent(value)]));
  } catch {
    throw new AppError('invalid-argument', 'Invalid path encoding');
  }
}

function queryInput(req: Request) {
  const start = req.url.indexOf('?');
  const params = new URLSearchParams(start < 0 ? '' : req.url.slice(start + 1));
  const query: Record<string, unknown> = Object.create(null);
  for (const [key, value] of params) {
    if (Object.hasOwn(query, key)) throw new AppError('invalid-argument', `Repeated query parameter: ${key}`);
    query[key] = ['limit', 'priority'].includes(key) && /^\d+$/.test(value) ? Number(value)
      : key === 'includeArchived' && ['true', 'false'].includes(value) ? value === 'true' : value;
  }
  return query;
}

const internalFields = new Set(['searchTokens', 'lastActorId', 'lastVia', 'teamPrivate', 'attachmentUploads']);
export function cleanResult(result: Result): Result {
  return JSON.parse(JSON.stringify(result, (key, value: unknown) => internalFields.has(key) ? undefined : value)) as Result;
}

function writeError(res: Response, error: unknown) {
  if (!(error instanceof AppError)) {
    console.error('API request failed', error instanceof Error ? error.name : 'UnknownError');
    error = new AppError('internal', 'Internal error');
  }
  const { code, message, details } = error as AppError;
  if (code === 'unauthenticated') res.set('WWW-Authenticate', 'Bearer');
  if (code === 'resource-exhausted') res.set('Retry-After', '60');
  res.status(HTTP_STATUS[code]).json({ error: { code, message, details: details ?? null } });
}

export async function apiHandler(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  res.vary('Origin');
  const origin = req.get('Origin');
  try {
    if (isRunnerPath(req.path)) {
      await rateLimitClient(req);
      await runnerHandler(req, res);
      return;
    }
    if (origin) {
      if (!allowedOrigins.has(origin)) throw new AppError('permission-denied', 'Origin is not allowed');
      res.set('Access-Control-Allow-Origin', origin);
    }
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Brainiac-Agent, X-YG-Agent');
      res.status(204).end();
      return;
    }
    if (req.method === 'GET' && [`${prefix}/openapi.json`, `${prefix}/openapi.json/`].includes(req.path)) {
      res.json(buildOpenApi());
      return;
    }
    const endpoint = endpoints.find(({ route, test }) => route.method === req.method && test.test(req.path));
    const portability = portabilityRoutes.find(({ method, test }) => method === req.method && test.test(req.path));
    const webhook = webhookRoutes.find(({ method, test }) => method === req.method && test.test(req.path));
    const automation = automationRoutes.find(({ method, test }) => method === req.method && test.test(req.path));
    const attachment = attachmentRoutes.find(({ method, test }) => method === req.method && test.test(req.path));
    if (!endpoint && !portability && !webhook && !automation && !attachment) throw new AppError('not-found', 'Route not found');
    await rateLimitClient(req);
    const actor = await authenticate(req.get('Authorization'), 'api', !automation?.readOnlyPreview).catch(async (error: unknown) => {
      if (error instanceof AppError && error.code === 'unauthenticated') await recordAuthFailure(req);
      throw error;
    });
    if (automation?.readOnlyPreview) rateLimitAutomationPreview(rateIdentity(actor));
    else await rateLimit(`api:${rateIdentity(actor)}`, 120, 60_000);
    if (attachment) {
      if (fromMcp(req)) throw new AppError('not-found', 'Route not found');
      const path = parse(attachment.params as ZodType<AttachmentPath>, decodeParams(attachment.test.exec(req.path)?.groups ?? {}));
      parse(attachment.query, queryInput(req));
      parse(attachment.body, req.body ?? {});
      await attachment.execute(actor, path, res);
      return;
    }
    if (automation) {
      if (fromMcp(req)) throw new AppError('not-found', 'Route not found');
      const path = parse(automation.params, decodeParams(automation.test.exec(req.path)?.groups ?? {}));
      const query = queryInput(req);
      parse(automation.query, query);
      const body = parse(automation.body, req.body ?? {});
      const key = req.get('Idempotency-Key');
      const execute = async () => ({ data: await automation.execute({ actor, path, query, body }) });
      let result;
      if (key !== undefined) {
        if (!automation.idempotent) throw new AppError('invalid-argument', 'This automation operation does not accept an Idempotency-Key');
        const { workspaceId } = path;
        await authorizeAutomationAdmin(actor, workspaceId);
        const scope = JSON.stringify([rateIdentity(actor), actor.uid, automation.name, path]);
        result = await idempotentWrite(scope, key, body, execute, async (cached) => {
          const { data } = cached as { data: { id: string } };
          await getAutomation(actor, workspaceId, data.id);
        });
      } else {
        result = await execute();
      }
      res.status(Number(automation.success)).json(result);
      return;
    }
    if (webhook) {
      const path = parse(webhook.params, decodeParams(webhook.test.exec(req.path)?.groups ?? {}));
      const query = queryInput(req);
      parse(webhook.query, query);
      if (req.get('Idempotency-Key') !== undefined) {
        throw new AppError('invalid-argument', 'Webhook operations do not accept an Idempotency-Key');
      }
      const data = await webhook.execute({ actor, path, query, body: req.body === undefined ? {} : req.body });
      res.status(webhook.method === 'POST' ? 201 : 200).json({ data });
      return;
    }
    if (portability) {
      const path = parse(portability.params, decodeParams(portability.test.exec(req.path)?.groups ?? {}));
      const query = queryInput(req);
      parse(portability.query, query);
      await portability.execute({ req, res, actor, workspaceId: path.workspaceId, query });
      return;
    }
    const { route, operation, test } = endpoint!;
    const path = decodeParams(test.exec(req.path)?.groups ?? {});
    parse(route.params as ZodType, path);
    const query = queryInput(req);
    parse(route.query as ZodType, query);
    const body = req.method === 'GET' ? {} : req.body === undefined ? {} : req.body as unknown;
    parse(route.body as ZodType, body);
    const input = parse(route.input as ZodType, { ...(body as object), ...query, ...path });
    const client = serviceClient(actor);
    // Agent clients (the stdio MCP server marks its requests) get the same human-approval gate as
    // remote MCP for sensitive actions.
    if (fromMcp(req)) await requireApproval(actor, operation, input as Record<string, unknown>);
    const execute = async () => cleanResult(await (client[operation] as (params: unknown) => Promise<Result>)(input));
    const key = req.get('Idempotency-Key');
    const workspaceId = path.workspaceId;
    const result = key !== undefined && workspaceId && (route.method === 'POST' || route.method === 'PATCH')
      ? await (async () => {
        await authorize(actor, workspaceId, route.permission);
        const scope = JSON.stringify([rateIdentity(actor), actor.uid, operation, path]);
        return idempotentWrite(scope, key, input, execute, (cached) => authorizeReplay(actor, operation, workspaceId, path, cached));
      })()
      : await execute();
    res.status(route.method === 'POST' ? 201 : 200).json(result);
  } catch (error) {
    if (res.headersSent || res.destroyed) res.destroy();
    else writeError(res, error);
  }
}

export const api = onRequest({ region: REGION, maxInstances: 3 }, apiHandler);
