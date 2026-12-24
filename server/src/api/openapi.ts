import { operationEntries } from '@brainiac/mcp';
import { z } from 'zod';
import { portabilityRoutes } from './portability.js';
import { automationRoutes } from './automations.js';
import { attachmentRoutes } from './attachments.js';
import { webhookRoutes } from './webhooks.js';

const versions = { GET: '200', POST: '201', PATCH: '200', DELETE: '200' } as const;
const errorResponse = {
  description: 'Brainiac error',
  content: { 'application/json': { schema: {
    type: 'object', required: ['error'], properties: { error: {
      type: 'object', required: ['code', 'message', 'details'],
      properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} },
    } },
  } } },
};
const successResponse = {
  description: 'Brainiac response. Paginated operations may include a nextCursor.',
  content: { 'application/json': { schema: {
    type: 'object', required: ['data'], properties: { data: {}, nextCursor: { type: 'string' } },
  } } },
};

function wireSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' });
}

export function buildOpenApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  const entries = [...operationEntries().map(([name, route]) => ({ ...route, name, csv: false, portability: false, success: versions[route.method], idempotent: route.method === 'POST' || route.method === 'PATCH' })),
    ...portabilityRoutes.map((route) => ({ ...route, portability: true, success: '200', idempotent: route.method === 'POST' })),
    ...webhookRoutes.map((route) => ({ ...route, csv: false, portability: false, success: versions[route.method], idempotent: false })),
    ...attachmentRoutes.map((route) => ({ ...route, csv: false, portability: false, idempotent: false })),
    ...automationRoutes.map((route) => ({ ...route, csv: false, portability: false }))];
  for (const route of entries) {
    const parameters = [
      ...Object.entries(route.params.shape).map(([name, schema]) => ({ in: 'path', name, required: true, schema: wireSchema(schema) })),
      ...Object.entries(route.query.shape).map(([name, schema]) => ({ in: 'query', name, required: !schema.safeParse(undefined).success, schema: wireSchema(schema) })),
    ];
    if (route.idempotent) {
      parameters.push({
        in: 'header', name: 'Idempotency-Key', required: false,
        ...(route.portability ? { description: 'Required unless dryRun is true.' } : {}),
        schema: wireSchema(z.string().min(1).max(200).regex(/^[!-~]+$/)),
      });
    }
    const path = paths[route.path] ??= {};
    path[route.method.toLowerCase()] = {
      operationId: route.name, summary: route.description, 'x-brainiac-permission': route.permission, parameters,
      ...(route.method !== 'GET' ? { requestBody: {
        required: !route.body.safeParse({}).success, content: { 'application/json': { schema: wireSchema(route.body) } },
      } } : {}),
      responses: {
        [route.success]: 'binary' in route && route.binary ? {
          description: 'Verified attachment bytes with the verified Content-Type.',
          headers: Object.fromEntries(['Content-Length', 'Content-Disposition', 'X-Content-Type-Options', 'Content-Security-Policy', 'Cache-Control']
            .map((name) => [name, { schema: { type: 'string' } }])),
          content: { '*/*': { schema: { type: 'string', format: 'binary' } } },
        } : route.csv ? {
          description: 'A CSV page. X-Brainiac-Next-Cursor is present when more results may exist.',
          headers: { 'X-Brainiac-Next-Cursor': { schema: { type: 'string' } } },
          content: { 'text/csv': { schema: { type: 'string' } } },
        } : 'response' in route && route.response ? {
          description: 'Brainiac response',
          content: { 'application/json': { schema: wireSchema(z.strictObject({ data: route.response })) } },
        } : successResponse, '400': errorResponse, '401': errorResponse,
        '403': errorResponse, '404': errorResponse, '409': errorResponse, '412': errorResponse,
        '429': errorResponse, '500': errorResponse,
      },
    };
  }
  paths['/openapi.json'] = {
    get: { operationId: 'openapi', summary: 'Get this OpenAPI document', security: [], responses: {
      '200': { description: 'OpenAPI 3.1 document', content: { 'application/json': { schema: { type: 'object' } } } },
    } },
  };
  return {
    openapi: '3.1.0', info: { title: 'Brainiac REST API', version: '1.0.0' }, servers: [{ url: '/api/v1' }],
    security: [{ bearerAuth: [] }],
    components: { securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', description: 'Scoped Brainiac personal access token or the app session token' },
    } },
    paths,
  };
}
