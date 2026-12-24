import {
  attachmentSchema, idSchema, isRasterAttachment, MAX_ATTACHMENT_BYTES, MAX_ISSUE_ATTACHMENTS,
  sniffAttachment, type Attachment, type AttachmentContentType,
} from '@brainiac/domain';
import { FieldPath, FieldValue, type DocumentSnapshot } from '@brainiac/localdb/admin';
import { z } from 'zod';
import { bucket } from '../platform/storage.js';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { assertCanSeeTeam, authorize, require as requirePermission, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';

export const WORKSPACE_ATTACHMENT_QUOTA_BYTES = 5 * 1024 ** 3;
const RESERVATION_MS = 30 * 60_000;
const objectPath = /^workspaces\/([A-Za-z0-9_-]{1,128})\/issues\/([A-Za-z0-9_-]{1,128})\/attachments\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9][A-Za-z0-9._-]{0,119})$/;
const ingressMetadata = {
  contentType: 'application/octet-stream',
  contentDisposition: 'attachment',
  cacheControl: 'private, no-store',
};

const createUploadInput = z.strictObject({
  workspaceId: idSchema, issueId: idSchema,
  name: z.string().trim().min(1).max(180).regex(/^[^/\\\p{Cc}]+$/u),
  size: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
});

interface AttachmentRecord extends Attachment {
  fileName: string;
  generation?: string;
  deleting?: boolean;
}

type RejectReason = NonNullable<Attachment['rejectReason']>;

const issueRef = (ws: string, issueId: string) => db.doc(`workspaces/${ws}/issues/${issueId}`);
const quotaRef = (ws: string) => db.doc(`_server/attachmentUsage/workspaces/${ws}`);
const objectName = (issuePath: string, id: string, fileName: string) => `${issuePath}/attachments/${id}/${fileName}`;

export function attachmentBucket() {
  return bucket;
}

function activeIssue(snap: DocumentSnapshot) {
  return snap.exists && !snap.get('deletedAt') && !snap.get('archivedAt') && snap.get('draft') !== true
    && typeof snap.get('teamPrivate') === 'boolean' && typeof snap.get('teamId') === 'string';
}

function assertIssue(ctx: WorkspaceContext, snap: DocumentSnapshot) {
  if (!activeIssue(snap)) throw new AppError('not-found', 'Issue not found');
  assertCanSeeTeam(ctx, snap.get('teamId'), snap.get('teamPrivate'));
}

function safeName(name: string) {
  const ext = /\.[A-Za-z0-9]{1,16}$/.exec(name)?.[0] ?? '';
  const stem = name.slice(0, name.length - ext.length)
    .replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, '');
  return (stem || 'attachment').slice(0, 120 - ext.length) + ext;
}

export async function createAttachmentUpload(actor: Actor, raw: unknown) {
  const { workspaceId, issueId, name, size } = parse(createUploadInput, raw);
  const issue = issueRef(workspaceId, issueId);
  const attachments = issue.collection('attachments');
  const ref = attachments.doc();
  const fileName = safeName(name);
  const bucket = attachmentBucket().name;
  return db.runTransaction(async (tx) => {
    const ctx = await authorize(actor, workspaceId, 'issues.update', tx);
    if (ctx.role === 'viewer') throw new AppError('permission-denied', 'Team write access is required');
    assertIssue(ctx, await tx.get(issue));
    if ((await tx.get(attachments.limit(MAX_ISSUE_ATTACHMENTS))).size >= MAX_ISSUE_ATTACHMENTS) {
      throw new AppError('resource-exhausted', 'Issue attachment limit reached');
    }
    const createdAt = now();
    const expiresAt = createdAt + RESERVATION_MS;
    const attachment: Attachment = {
      id: ref.id, issueId, name, size, kind: 'file', contentType: null,
      uploadedBy: actor.uid, createdAt, state: 'pending',
    };
    tx.create(ref, { ...attachment, fileName });
    tx.update(issue, new FieldPath('attachmentUploads', ref.id), { uid: actor.uid, fileName, size, expiresAt });
    return { attachment, bucket, path: objectName(issue.path, ref.id, fileName), expiresAt, metadata: ingressMetadata };
  });
}

const objectErrorCode = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** The trigger is at-least-once. Record only the sanitized generation. */
export async function finalizeAttachment(event: { bucket: string; name: string; generation: string | number }) {
  const match = objectPath.exec(event.name);
  const bucket = attachmentBucket();
  if (!match || event.bucket !== bucket.name) return;
  const [, ws, issueId, id, fileName] = match;
  if (!ws || !issueId || !id || !fileName) return;
  const generation = String(event.generation);
  const live = bucket.file(event.name);
  const file = bucket.file(event.name, { generation });
  const issue = issueRef(ws, issueId);
  const ref = issue.collection('attachments').doc(id);
  const [metadata] = await live.getMetadata().catch((error: unknown) => {
    if (objectErrorCode(error) === 404) return [];
    throw error;
  });
  if (!metadata || String(metadata.generation) !== generation) return;
  const initial = (await ref.get()).data() as AttachmentRecord | undefined;
  if (initial?.fileName === fileName && initial.state === 'ready' && initial.generation === generation) return;
  if (!initial || initial.fileName !== fileName || initial.state !== 'pending' || initial.deleting) {
    await file.delete({ ignoreNotFound: true });
    return;
  }

  let contentType: AttachmentContentType | null = null;
  let rejectReason: RejectReason = 'invalid-upload';
  if (Number(metadata.size) === initial.size && initial.size <= MAX_ATTACHMENT_BYTES && !metadata.contentEncoding) {
    const verified = attachmentSchema.shape.contentType.safeParse(metadata.metadata?.brainiacVerifiedType);
    if (verified.success && verified.data === metadata.contentType) {
      contentType = verified.data;
    } else {
      try {
        const [bytes] = await file.download({ decompress: false });
        const sniffed = sniffAttachment(bytes, initial.name);
        if (sniffed) {
          // Replace the uploaded generation. The new one carries only server-owned metadata.
          // Its finalize event commits the quota and publishes the ready state.
          await live.save(bytes, {
            resumable: false,
            preconditionOpts: { ifGenerationMatch: generation },
            metadata: {
              contentType: sniffed,
              contentDisposition: `attachment; filename="${fileName}"`,
              cacheControl: 'private, no-store',
              metadata: { brainiacVerifiedType: sniffed },
            },
          });
          return;
        }
        rejectReason = 'unsupported-type';
      } catch (error) {
        if ([404, 412].includes(Number(objectErrorCode(error)))) return;
        throw error;
      }
    }
  }

  const accepted = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.data() as AttachmentRecord | undefined;
    if (!current || current.deleting || current.fileName !== fileName) return false;
    if (current.state === 'ready') return current.generation === generation;
    if (current.state !== 'pending') return false;

    const parent = await tx.get(issue);
    let reason: RejectReason = rejectReason;
    let verified = contentType;
    if (verified) {
      try {
        const ctx = await authorize({ uid: current.uploadedBy, email: null, via: 'web' }, ws, 'issues.update', tx);
        if (ctx.role === 'viewer') throw new AppError('permission-denied', 'Team write access is required');
        else assertIssue(ctx, parent);
      } catch (error) {
        if (!(error instanceof AppError) || !['permission-denied', 'not-found'].includes(error.code)) throw error;
        verified = null;
        reason = 'access-revoked';
      }
    }
    if (verified) {
      const usage = quotaRef(ws);
      const total = ((await tx.get(usage)).get('bytes') as number | undefined ?? 0) + current.size;
      if (total <= WORKSPACE_ATTACHMENT_QUOTA_BYTES) {
        tx.set(usage, { bytes: total });
      } else {
        verified = null;
        reason = 'quota-exceeded';
      }
    }
    if (parent.exists) tx.update(issue, new FieldPath('attachmentUploads', id), FieldValue.delete());
    if (!verified) {
      tx.update(ref, { state: 'rejected', rejectReason: reason });
      return false;
    }
    tx.update(ref, {
      state: 'ready', contentType: verified, generation,
      kind: isRasterAttachment(verified) ? 'image' : 'file',
    });
    return true;
  });
  if (!accepted) await file.delete({ ignoreNotFound: true });
}

export async function listAttachments(actor: Actor, ws: string, issueId: string) {
  const ctx = await authorize(actor, ws, 'issues.read');
  const issue = issueRef(ws, issueId);
  assertIssue(ctx, await issue.get());
  const page = await issue.collection('attachments').limit(MAX_ISSUE_ATTACHMENTS).get();
  return page.docs.filter((doc) => !doc.get('deleting')).map((doc) => attachmentSchema.parse(doc.data()));
}

export async function downloadAttachment(actor: Actor, ws: string, issueId: string, id: string) {
  const ctx = await authorize(actor, ws, 'issues.read');
  const issue = issueRef(ws, issueId);
  assertIssue(ctx, await issue.get());
  const record = (await issue.collection('attachments').doc(id).get()).data() as AttachmentRecord | undefined;
  if (!record || record.deleting || record.state !== 'ready' || !record.generation || !record.contentType) {
    throw new AppError('not-found', 'Attachment content not found');
  }
  const file = attachmentBucket().file(objectName(issue.path, id, record.fileName), { generation: record.generation });
  try {
    await file.getMetadata();
  } catch (error) {
    if (objectErrorCode(error) === 404) throw new AppError('not-found', 'Attachment content not found');
    throw error;
  }
  return {
    stream: file.createReadStream({ decompress: false }),
    contentLength: record.size,
    contentType: record.contentType,
    disposition: `${isRasterAttachment(record.contentType) ? 'inline' : 'attachment'}; filename="${record.fileName}"`,
  };
}

export async function deleteAttachment(actor: Actor, ws: string, issueId: string, id: string) {
  const issue = issueRef(ws, issueId);
  const ref = issue.collection('attachments').doc(id);
  const record = await db.runTransaction(async (tx) => {
    const ctx = await authorize(actor, ws, 'issues.read', tx);
    assertIssue(ctx, await tx.get(issue));
    const current = (await tx.get(ref)).data() as AttachmentRecord | undefined;
    if (!current) throw new AppError('not-found', 'Attachment not found');
    const adminDelete = (ctx.role === 'admin' || ctx.role === 'owner')
      && ctx.permissions.has('issues.delete')
      && (!actor.token || actor.token.scopes.includes('admin'));
    if (!adminDelete) {
      if (current.uploadedBy !== actor.uid) throw new AppError('permission-denied', 'Uploader or workspace admin required');
      requirePermission(ctx, 'issues.update');
    }
    tx.update(ref, { deleting: true });
    tx.update(issue, new FieldPath('attachmentUploads', id), FieldValue.delete());
    return current;
  });

  // Disable uploads/downloads before removing bytes. A retry resumes a staged deletion.
  await attachmentBucket().file(objectName(issue.path, id, record.fileName)).delete({ ignoreNotFound: true });
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    if (snap.get('state') === 'ready') {
      const usage = quotaRef(ws);
      const bytes = (await tx.get(usage)).get('bytes') as number | undefined;
      tx.set(usage, { bytes: Math.max(0, (bytes ?? 0) - record.size) });
    }
    tx.delete(ref);
    await audit(ws, actor, 'attachment.deleted', 'attachment', id, { issueId }, tx);
  });
  return { id, deleted: true as const };
}
