/** Pictures and videos a run's documents show. They are kept as files of the task, so they are shared with the team like any other. */
import { createHash } from 'node:crypto';
import { runFileSchema, type AgentRun } from '@brainiac/domain';
import { db } from '../core/admin.js';
import { AppError, parse } from '../core/errors.js';
import type { DeviceActor } from './agents.js';
import { attachmentBucket, createAttachmentUpload } from './attachments.js';

export async function addRunFile(d: DeviceActor, runId: string, raw: unknown): Promise<{ url: string }> {
  const { path, data } = parse(runFileSchema, raw);
  const ws = d.workspaceId;
  const run = (await db.doc(`workspaces/${ws}/agentRuns/${runId}`).get()).data() as AgentRun | undefined;
  if (!run || run.deviceId !== d.deviceId) throw new AppError('not-found', 'Run not found');
  const bytes = Buffer.from(data, 'base64');
  const attachments = db.collection(`workspaces/${ws}/issues/${run.issueId}/attachments`);
  const url = (id: string) => ({ url: `/workspaces/${ws}/issues/${run.issueId}/attachments/${id}/content` });
  // The same file of an earlier attempt is used again rather than stored twice.
  const sourceUrl = `repo:${path}#${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`;
  const known = await attachments.where('sourceUrl', '==', sourceUrl).limit(1).get();
  if (known.docs[0] && known.docs[0].get('state') !== 'rejected') return url(known.docs[0].id);
  const slot = await createAttachmentUpload({ uid: run.runAsUserId, email: null, via: 'web' }, {
    workspaceId: ws, issueId: run.issueId, name: path.split('/').at(-1)!.slice(-180), size: bytes.length,
  });
  await attachments.doc(slot.attachment.id).update({ sourceUrl });
  await attachmentBucket().file(slot.path).save(bytes, { resumable: false, metadata: slot.metadata });
  return url(slot.attachment.id);
}
