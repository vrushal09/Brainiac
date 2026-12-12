import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Attachment } from '@yg/domain';
import type { Request, Response } from '../../src/platform/https.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiHandler } from '../../src/api/index.js';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { attachmentBucket, createAttachmentUpload, finalizeAttachment, importAttachment, WORKSPACE_ATTACHMENT_QUOTA_BYTES } from '../../src/services/attachments.js';
import { createApiToken } from '../../src/services/workspaces.js';
import { exportPage } from '../../src/services/workspace-export.js';

const workspaceId = `att-${randomUUID()}`;
const root = db.collection('workspaces').doc(workspaceId);
const quota = db.doc(`_server/attachmentUsage/workspaces/${workspaceId}`);
const route = (issue: string) => `/workspaces/${workspaceId}/issues/${issue}/attachments`;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a164AAAAASUVORK5CYII=', 'base64');
const bucket = attachmentBucket();
const pathFixtures: string[] = [];
let server: Server;
let url: string;
let owner: Actor;
let ownerRead: string;
let ownerAdmin: string;
let memberWrite: string;

beforeAll(async () => {
  const [a, b] = await Promise.all([auth.createUser({}), auth.createUser({})]);
  owner = { uid: a.uid, email: null, via: 'web' };
  const member: Actor = { uid: b.uid, email: null, via: 'web' };
  await Promise.all([
    root.set({ name: 'Attachments' }),
    root.collection('members').doc(a.uid).set({ role: 'owner', teamIds: [], deactivated: false }),
    root.collection('members').doc(b.uid).set({ role: 'member', teamIds: [], deactivated: false }),
    ...['private', 'public', 'quota', 'limit', 'archived'].map((id) => root.collection('issues').doc(id).set({
      id, teamId: id, teamPrivate: id === 'private', draft: false, deletedAt: null, archivedAt: id === 'archived' ? Date.now() : null,
    })),
  ]);
  ownerRead = (await createApiToken(owner, { workspaceId, name: 'Read', scopes: ['read'] })).token;
  ownerAdmin = (await createApiToken(owner, { workspaceId, name: 'Admin', scopes: ['admin'] })).token;
  memberWrite = (await createApiToken(member, { workspaceId, name: 'Write', scopes: ['read', 'issues:write'] })).token;

  server = createServer((req, res) => {
    const request = Object.assign(req, {
      path: new URL(req.url!, 'http://localhost').pathname,
      get: (name: string) => req.headers[name.toLowerCase()],
    }) as unknown as Request;
    const response = Object.assign(res, {
      set(name: string | Record<string, string>, value?: string) {
        for (const [key, entry] of Object.entries(typeof name === 'string' ? { [name]: value! } : name)) res.setHeader(key, entry);
      },
      vary: (name: string) => res.setHeader('Vary', name),
      status(code: number) { res.statusCode = code; return response; },
      json(data: unknown) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
        return response;
      },
    }) as unknown as Response;
    void apiHandler(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  url = `http://127.0.0.1:${address.port}/api/v1`;
}, 30_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await Promise.all(pathFixtures.map((path) => bucket.file(path).delete({ ignoreNotFound: true })));
});

const request = (path: string, token = ownerRead, method = 'GET') =>
  fetch(url + path, { method, headers: { Authorization: `Bearer ${token}` } });

async function upload(issueId: string, name: string, bytes: Buffer, declaredType: string) {
  const reservation = await createAttachmentUpload(owner, { workspaceId, issueId, name, size: bytes.length });
  const { path, attachment } = reservation;
  const ref = root.collection('issues').doc(issueId).collection('attachments').doc(attachment.id);
  const file = bucket.file(path);
  pathFixtures.push(path);
  await file.save(bytes, {
    resumable: false,
    metadata: { contentType: declaredType },
  });
  const [original] = await file.getMetadata();
  const dispatch = (generation: string | number) => finalizeAttachment({ bucket: bucket.name, name: path, generation });
  await dispatch(original.generation!);
  if ((await ref.get()).get('state') === 'pending') {
    const [sanitized] = await file.getMetadata();
    expect(String(sanitized.generation)).not.toBe(String(original.generation));
    await dispatch(sanitized.generation!);
    await dispatch(sanitized.generation!);
    await dispatch(original.generation!);
  }
  return { id: attachment.id, ref, file, path };
}

describe('attachments with local files, the database and REST auth', () => {
  it('verifies PNG, removes the staging token and streams matching bytes with restricted headers', async () => {
    const { id, ref, file } = await upload('private', 'photo.png', png, 'text/html');
    expect((await ref.get()).data()).toMatchObject({ state: 'ready', contentType: 'image/png', kind: 'image' });
    expect((await quota.get()).get('bytes')).toBe(png.length);
    const [stored] = await file.getMetadata();
    expect(stored.contentDisposition).toBe('attachment; filename="photo.png"');
    expect(stored.contentType).toBe('image/png');

    const content = route('private') + `/${id}/content`;
    const response = await request(content);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('Content-Length')).toBe(String(png.length));
    expect(response.headers.get('Content-Disposition')).toBe('inline; filename="photo.png"');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'");
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    expect((await request(content, memberWrite)).status).toBe(404);
    expect((await request(route('private'), memberWrite)).status).toBe(404);
    const listed = await (await request(route('private'))).json() as { data: Attachment[] };
    expect(listed.data).toEqual([expect.objectContaining({ id, state: 'ready' })]);
    expect(listed.data[0]).not.toHaveProperty('generation');
    const exported = await exportPage(owner, workspaceId, { collection: 'attachments', parentId: 'private', limit: 100 });
    expect(exported.data).toEqual([{ ...listed.data[0], parentId: 'private' }]);
  });

  it.each([
    ['fake.png', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'image/png'],
    ['web.html', '<!doctype html><title>HTML</title>', 'text/html'],
  ])('rejects and deletes %s', async (name, body, declaredType) => {
    const { ref, file } = await upload('public', name, Buffer.from(body), declaredType);
    expect((await ref.get()).data()).toMatchObject({ state: 'rejected', rejectReason: 'unsupported-type', contentType: null });
    expect(await file.exists()).toEqual([false]);
  });

  it('accepts files copied from Linear/Plane, also on archived issues, once per source URL', async () => {
    const source = 'https://uploads.linear.app/a/b/shot.png';
    expect(await importAttachment(workspaceId, 'archived', owner.uid, { url: source, name: 'shot.png', bytes: png })).toBe('created');
    expect(await importAttachment(workspaceId, 'archived', owner.uid, { url: source, name: 'shot.png', bytes: png })).toBe('exists');
    const ref = (await root.collection('issues').doc('archived').collection('attachments').get()).docs[0]!.ref;
    const path = `workspaces/${workspaceId}/issues/archived/attachments/${ref.id}/shot.png`;
    pathFixtures.push(path);
    for (let i = 0; i < 2 && (await ref.get()).get('state') === 'pending'; i++) {
      const [meta] = await bucket.file(path).getMetadata();
      await finalizeAttachment({ bucket: bucket.name, name: path, generation: meta.generation! });
    }
    expect((await ref.get()).data()).toMatchObject({ state: 'ready', contentType: 'image/png', sourceUrl: source, importedBy: owner.uid });
    // Browser uploads to archived issues are still refused.
    await expect(createAttachmentUpload(owner, { workspaceId, issueId: 'archived', name: 'x.png', size: png.length })).rejects.toThrow();
  });

  it('rejects over-quota content and removes the object', async () => {
    const before = (await quota.get()).get('bytes');
    await quota.set({ bytes: WORKSPACE_ATTACHMENT_QUOTA_BYTES - png.length + 1 });
    try {
      const { ref, file } = await upload('quota', 'photo.png', png, 'image/png');
      expect((await ref.get()).data()).toMatchObject({ state: 'rejected', rejectReason: 'quota-exceeded' });
      expect(await file.exists()).toEqual([false]);
      expect((await quota.get()).get('bytes')).toBe(WORKSPACE_ATTACHMENT_QUOTA_BYTES - png.length + 1);
    } finally {
      await quota.set({ bytes: before });
    }
  });

  it('serves text as an attachment and audits authorized deletes only', async () => {
    const text = Buffer.from('notes for review');
    const { id, ref, file } = await upload('public', 'notes.txt', text, 'text/html');
    const item = route('public') + `/${id}`;
    const response = await request(item + '/content');
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="notes.txt"');
    expect(await response.text()).toBe(text.toString());
    const prior = (await quota.get()).get('bytes');
    expect((await request(item, memberWrite, 'DELETE')).status).toBe(403);
    expect((await ref.get()).exists).toBe(true);
    expect(await file.exists()).toEqual([true]);
    expect((await request(item, ownerAdmin, 'DELETE')).status).toBe(200);
    expect((await ref.get()).exists).toBe(false);
    expect(await file.exists()).toEqual([false]);
    expect((await quota.get()).get('bytes')).toBe(prior - text.length);
    const logs = await root.collection('auditLogs').where('targetId', '==', id).limit(5).get();
    expect(logs.docs.map((log) => log.data())).toEqual([expect.objectContaining({
      action: 'attachment.deleted', actorId: owner.uid, targetType: 'attachment', metadata: { issueId: 'public' },
    })]);
  });

  it('streams a large file with a fixed content length', async () => {
    const bytes = Buffer.alloc(11 * 1024 * 1024, 0x61);
    bytes.write('%PDF-');
    const { id } = await upload('public', 'large.pdf', bytes, 'application/octet-stream');
    const response = await request(route('public') + `/${id}/content`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('Content-Length')).toBe(String(bytes.length));
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    expect((await request(route('public') + `/${id}`, ownerAdmin, 'DELETE')).status).toBe(200);
  });

  it('enforces the 50-attachment cap when two callers compete for the last slot', async () => {
    const batch = db.batch();
    const parent = root.collection('issues').doc('limit');
    for (let i = 0; i < 49; i++) batch.create(parent.collection('attachments').doc(String(i)), { state: 'rejected' });
    await batch.commit();
    const args = { workspaceId, issueId: 'limit', name: 'note.txt', size: 10 };
    const results = await Promise.allSettled([createAttachmentUpload(owner, args), createAttachmentUpload(owner, args)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'resource-exhausted' }) }));
    expect((await parent.collection('attachments').limit(51).get()).size).toBe(50);
  });
});
