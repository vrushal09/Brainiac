import type { DocumentReference, QueryDocumentSnapshot } from '@brainiac/localdb/admin';
import {
  EXPORT_COLLECTIONS,
  attachmentSchema,
  BACKUP_NESTED,
  encodeCsvRow,
  idSchema,
  ISSUE_CSV_FIELDS,
  MAX_CUSTOM_FIELDS,
  type CustomFieldDef,
} from '@brainiac/domain';
import { FieldPath, type Query } from '@brainiac/localdb/admin';
import { z } from 'zod';
import { db } from '../core/admin.js';
import { authorize, require as requirePermission, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { listIssues, listIssuesQuery } from './issues.js';

export const exportQuery = z.strictObject({
  collection: z.enum(EXPORT_COLLECTIONS),
  parentId: idSchema.optional(),
  // `id`, or for nested collections without parentId: `parentId:` (parent done) / `parentId:childId`.
  cursor: z.string().max(260).regex(/^[A-Za-z0-9_-]+(:[A-Za-z0-9_-]*)?$/).optional(),
  limit: z.number().int().min(1).max(500).default(100),
});

const WALK_PARENTS_PER_PAGE = 200;
const PAGE_BYTES = 4_000_000;
export const csvExportQuery = listIssuesQuery
  .extend({
    cursor: z.string().min(1).max(200).optional(),
    includeArchived: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).default(50),
  })
  .strict();

export async function authorizeExport(actor: Actor, workspaceId: string) {
  const ctx = await authorize(actor, workspaceId, 'export.run');
  if (ctx.role !== 'admin' && ctx.role !== 'owner') {
    throw new AppError('permission-denied', 'Workspace admin access is required');
  }
  return ctx;
}

export async function exportManifest(actor: Actor, workspaceId: string) {
  await authorizeExport(actor, workspaceId);
  const workspace = await db.collection('workspaces').doc(workspaceId).get();
  if (!workspace.exists) throw new AppError('not-found', 'Workspace not found');
  const { name, kind, settings, schemaVersion } = workspace.data()!;
  return {
    format: 'brainiac-workspace',
    version: 1,
    workspaceId,
    workspace: { name, kind, settings, schemaVersion },
    collections: EXPORT_COLLECTIONS,
    nestedCollections: BACKUP_NESTED,
    maxPageSize: 500,
  };
}

export async function exportPage(
  actor: Actor,
  workspaceId: string,
  input: z.output<typeof exportQuery>,
) {
  await authorizeExport(actor, workspaceId);
  const { collection, parentId, cursor, limit } = input;
  const parent =
    collection === 'comments' || collection === 'milestones' || collection === 'attachments'
      ? BACKUP_NESTED[collection]
      : undefined;
  if (!parent && parentId) throw new AppError('invalid-argument', 'parentId is not allowed for this collection');
  const root = db.collection('workspaces').doc(workspaceId);
  if (parent && !parentId) return walkNested(root, parent, collection, cursor, limit);
  if (cursor?.includes(':')) throw new AppError('invalid-argument', 'Bad export cursor');
  const parentRef = parent ? root.collection(parent).doc(parentId!) : root;
  if (!(await parentRef.get()).exists) throw new AppError('not-found', 'Export parent not found');
  const query: Query = parentRef.collection(collection).orderBy(FieldPath.documentId());
  const data = [];
  let bytes = 0;
  let after = cursor;
  // Keep both the serialized page and the database read buffers bounded for large documents.
  while (true) {
    const size = Math.min(20, limit - data.length + 1);
    const page = await (after ? query.startAfter(after) : query).limit(size).get();
    for (const doc of page.docs) {
      const item = exportRecord(collection, doc, parentId);
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (data.length === limit || (data.length && bytes > PAGE_BYTES))
        return { data, nextCursor: after };
      data.push(item);
      after = doc.id;
    }
    if (page.size < size) return { data };
  }
}

function exportRecord(collection: string, doc: QueryDocumentSnapshot, parentId?: string) {
  const data = doc.data();
  if (collection === 'attachments') return { ...attachmentSchema.parse(data), parentId };
  if (collection === 'issues') delete data.attachmentUploads;
  return { ...data, id: doc.id, ...(parentId ? { parentId } : {}) };
}

/**
 * Pages a nested collection across every parent in ID order, so a full backup
 * needs ~N/limit requests instead of one per issue. Each page scans at most 200 parents.
 */
async function walkNested(
  root: DocumentReference,
  parent: string,
  collection: string,
  cursor: string | undefined,
  limit: number,
) {
  const [parentAfter, childAfter] = cursor ? (cursor.split(':') as [string, string]) : [undefined, undefined];
  let parents = root.collection(parent).orderBy(FieldPath.documentId());
  // `p:` = parent p finished; `p:c` = resume inside p after child c.
  if (parentAfter) parents = childAfter ? parents.startAt(parentAfter) : parents.startAfter(parentAfter);
  const parentPage = await parents.limit(WALK_PARENTS_PER_PAGE).select().get();
  const data: Record<string, unknown>[] = [];
  let bytes = 0;
  for (const [index, p] of parentPage.docs.entries()) {
    let children = p.ref.collection(collection).orderBy(FieldPath.documentId());
    if (index === 0 && childAfter && p.id === parentAfter) children = children.startAfter(childAfter);
    const room = limit - data.length;
    const page = await children.limit(room + 1).get();
    for (const [i, doc] of page.docs.entries()) {
      const item = exportRecord(collection, doc, p.id);
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (i === room || (data.length && bytes > PAGE_BYTES)) {
        const last = data.at(-1)!;
        return { data, nextCursor: last.parentId === p.id ? `${p.id}:${last.id as string}` : `${last.parentId as string}:` };
      }
      data.push(item);
    }
    if (data.length === limit) return { data, nextCursor: `${p.id}:` };
  }
  if (parentPage.size === WALK_PARENTS_PER_PAGE) return { data, nextCursor: `${parentPage.docs.at(-1)!.id}:` };
  return { data };
}

export async function exportIssuesCsv(
  actor: Actor,
  workspaceId: string,
  input: z.output<typeof csvExportQuery>,
) {
  const ctx = await authorizeExport(actor, workspaceId);
  requirePermission(ctx, 'issues.read');
  const { items, nextCursor } = await listIssues(actor, workspaceId, input);
  const root = db.collection('workspaces').doc(workspaceId);
  const lookUp = async (collection: string, ids: string[], field: string) => {
    const unique = [...new Set(ids)];
    const output = new Map<string, string>();
    for (let offset = 0; offset < unique.length; offset += 100) {
      const docs = await db.getAll(
        ...unique.slice(offset, offset + 100).map((id) => root.collection(collection).doc(id)),
      );
      for (const doc of docs)
        if (doc.exists && typeof doc.get(field) === 'string') output.set(doc.id, doc.get(field));
    }
    return output;
  };
  // One column per active custom field, ordered by position, so every page has the same header.
  const fieldDefs = (await root.collection('fields').limit(MAX_CUSTOM_FIELDS * 4).get()).docs
    .map((d) => ({ ...d.data(), id: d.id }) as CustomFieldDef)
    .filter((d) => !d.archivedAt)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const seen = new Map<string, number>();
  const fieldHeaders = fieldDefs.map((d) => {
    const n = (seen.get(d.name) ?? 0) + 1;
    seen.set(d.name, n);
    return `Custom: ${d.name}${n > 1 ? ` (${d.id})` : ''}`;
  });
  const fieldCell = (d: CustomFieldDef, v: unknown) =>
    v == null ? '' : d.type === 'select' ? d.options.find((o) => o.id === v)?.name ?? '' : typeof v === 'boolean' ? (v ? 'true' : 'false') : (v as string | number);
  const [statuses, emails, labels] = await Promise.all([
    lookUp(
      'statuses',
      items.map((issue) => issue.statusId),
      'name',
    ),
    lookUp(
      'members',
      items.flatMap((issue) => issue.assigneeIds),
      'email',
    ),
    lookUp(
      'labels',
      items.flatMap((issue) => issue.labelIds),
      'name',
    ),
  ]);
  return {
    csv:
      encodeCsvRow([...ISSUE_CSV_FIELDS, ...fieldHeaders]) +
      items
        .map((i) =>
          encodeCsvRow([
            i.title,
            i.description,
            statuses.get(i.statusId) ?? '',
            i.priority,
            JSON.stringify(i.assigneeIds.flatMap((id) => emails.get(id) || [])),
            JSON.stringify(i.labelIds.flatMap((id) => labels.get(id) ?? [])),
            i.dueDate,
            i.estimate,
            ...fieldDefs.map((d) => fieldCell(d, i.customFields?.[d.id])),
          ]),
        )
        .join(''),
    nextCursor,
  };
}
