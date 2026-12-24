import { idSchema, type Permission } from '@brainiac/domain';
import type { Request, Response } from '../platform/https.js';
import { z } from 'zod';
import type { Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { csvImportBody, importCsv } from '../services/csv-import.js';
import { MAX_IMPORT_BYTES } from '../services/import-job.js';
import { jsonRestoreBody, restoreJson } from '../services/json-restore.js';
import {
  authorizeExport,
  csvExportQuery,
  exportIssuesCsv,
  exportManifest,
  exportPage,
  exportQuery,
} from '../services/workspace-export.js';
import { openCursor, sealCursor } from './cursors.js';

const params = z.strictObject({ workspaceId: idSchema });
const empty = z.strictObject({});
const idempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[!-~]+$/);

interface Input {
  req: Request;
  res: Response;
  actor: Actor;
  workspaceId: string;
  query: Record<string, unknown>;
}
interface PortabilityRoute {
  name: string;
  path: string;
  method: 'GET' | 'POST';
  description: string;
  permission: Permission;
  query: z.ZodObject;
  body: z.ZodObject;
  csv?: boolean;
  execute: (input: Input) => Promise<void>;
}

const prefix = '/workspaces/{workspaceId}';

async function exportPosition(
  actor: Actor,
  operation: string,
  input: { workspaceId: string; cursor?: string },
) {
  if (!input.cursor) return undefined;
  await authorizeExport(actor, input.workspaceId);
  return openCursor(actor, operation, input, input.cursor);
}

function importInput<T>(req: Request, schema: z.ZodType<T & { dryRun: boolean }>) {
  if (req.rawBody && req.rawBody.length > MAX_IMPORT_BYTES) {
    throw new AppError('resource-exhausted', 'Import payload exceeds 16 MB');
  }
  const body = parse(schema, req.body);
  const header = req.get('Idempotency-Key');
  const key = header === undefined ? undefined : parse(idempotencyKey, header);
  if (!body.dryRun && !key)
    throw new AppError('invalid-argument', 'Idempotency-Key is required for an import');
  return { body, key };
}

const routes: PortabilityRoute[] = [
  {
    name: 'exportManifest',
    path: prefix + '/export/manifest',
    method: 'GET',
    description: 'Describe a Brainiac workspace backup',
    permission: 'export.run',
    query: empty,
    body: empty,
    async execute({ res, actor, workspaceId }) {
      res.json({ data: await exportManifest(actor, workspaceId) });
    },
  },
  {
    name: 'exportWorkspacePage',
    path: prefix + '/export',
    method: 'GET',
    description: 'Export a collection page in document ID order',
    permission: 'export.run',
    query: exportQuery,
    body: empty,
    async execute({ res, actor, workspaceId, query }) {
      const input = { workspaceId, ...parse(exportQuery, query) };
      const operation = 'exportWorkspacePage';
      const cursor = await exportPosition(actor, operation, input);
      const { data, nextCursor } = await exportPage(actor, workspaceId, { ...input, cursor });
      res.json({
        data,
        ...(nextCursor
          ? { nextCursor: await sealCursor(actor, operation, input, nextCursor) }
          : {}),
      });
    },
  },
  {
    name: 'exportIssuesCsv',
    path: prefix + '/export/issues.csv',
    method: 'GET',
    csv: true,
    description: 'Download a filtered page of issues as CSV',
    permission: 'export.run',
    query: csvExportQuery,
    body: empty,
    async execute({ res, actor, workspaceId, query }) {
      const input = { workspaceId, ...parse(csvExportQuery, query) };
      const operation = 'exportIssuesCsv';
      const cursor = await exportPosition(actor, operation, input);
      const result = await exportIssuesCsv(actor, workspaceId, { ...input, cursor });
      const nextCursor = result.nextCursor
        ? await sealCursor(actor, operation, input, result.nextCursor)
        : undefined;
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="issues.csv"');
      res.set('Access-Control-Expose-Headers', 'X-Brainiac-Next-Cursor');
      if (nextCursor) res.set('X-Brainiac-Next-Cursor', nextCursor);
      res.end(result.csv);
    },
  },
  ...(['csv', 'linear', 'jira'] as const).map((format): PortabilityRoute => ({
    name: `importIssues_${format}`,
    path: prefix + `/import/${format}`,
    method: 'POST',
    description: `Validate or import issues from ${format} CSV`,
    permission: 'issues.create',
    query: empty,
    body: csvImportBody,
    async execute({ req, res, actor, workspaceId }) {
      const { body, key } = importInput(req, csvImportBody);
      res.json({ data: await importCsv(actor, workspaceId, format, body, key) });
    },
  })),
  {
    name: 'restoreWorkspace',
    path: prefix + '/import/json',
    method: 'POST',
    description: 'Validate or restore a Brainiac backup into an empty or new workspace',
    permission: 'import.run',
    query: empty,
    body: jsonRestoreBody,
    async execute({ req, res, actor, workspaceId }) {
      const { body, key } = importInput(req, jsonRestoreBody);
      res.json({ data: await restoreJson(actor, workspaceId, body, key) });
    },
  },
];

export const portabilityRoutes = routes.map((route) => ({
  ...route,
  params,
  test: new RegExp(
    '^/api/v1' +
      route.path.replace('{workspaceId}', '(?<workspaceId>[^/]+)').replaceAll('.', '\\.') +
      '/?$',
  ),
}));
