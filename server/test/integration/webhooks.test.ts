import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Webhook } from '@brainiac/domain';
import type { Request, Response } from '../../src/platform/https.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiHandler } from '../../src/api/index.js';
import { auth, db } from '../../src/core/admin.js';
import { authorize, type Actor } from '../../src/core/authz.js';
import { createApiToken, createTeam, createWorkspace } from '../../src/services/workspaces.js';
import { onIssueWritten } from '../../src/triggers/issues.js';
import { deliverWebhook, onWebhookCommentCreated, onWebhookProjectUpdated } from '../../src/triggers/webhooks.js';
import { webhookCollection, webhookDeliveries, webhookSecret, type WebhookDelivery } from '../../src/webhooks/store.js';
import { attemptWebhookDelivery } from '../../src/webhooks/worker.js';

let receiver: Server;
let receiverUrl: string;
let redirectUrl: string;
let redirectHits: number;
let receiverStatus: number;
let ws: string;
let otherWs: string;
let teamId: string;
let privateTeam: string;
let admin: Actor;
let adminToken: string;
let readToken: string;
let memberToken: string;
let memberActor: Actor;
const received: { body: string; signature: string }[] = [];
const base = () => `/workspaces/${ws}/webhooks`;

async function fixtureActor(name: string, suffix: string): Promise<Actor> {
  const user = await auth.createUser({ email: `${name}-webhook-${suffix}@example.test`, password: 'fixture-password' });
  return { uid: user.uid, email: user.email!, via: 'web' };
}

beforeAll(async () => {
  vi.stubEnv('BRAINIAC_TEST', '1');
  vi.stubEnv('BRAINIAC_WEBHOOK_ALLOW_INSECURE_LOCAL', '1');
  const suffix = randomUUID().slice(0, 8);
  const [owner, adminActor, member] = await Promise.all([
    fixtureActor('owner', suffix), fixtureActor('admin', suffix), fixtureActor('member', suffix),
  ]);
  admin = adminActor;
  ({ workspaceId: ws, teamId } = await createWorkspace(owner, { name: 'Webhooks', slug: `hooks-${suffix}`, kind: 'organization' }));
  ({ workspaceId: otherWs } = await createWorkspace(owner, { name: 'Other', slug: `other-hooks-${suffix}`, kind: 'organization' }));
  for (const [actor, role] of [[admin, 'admin'], [member, 'member']] as const) {
    await db.doc(`workspaces/${ws}/members/${actor.uid}`).set({ userId: actor.uid, role, teamIds: [], deactivated: false });
  }
  privateTeam = (await createTeam(owner, { workspaceId: ws, name: 'Private', key: 'SEC', private: true })).teamId;
  adminToken = (await createApiToken(admin, { workspaceId: ws, name: 'Admin', scopes: ['admin'] })).token;
  readToken = (await createApiToken(admin, { workspaceId: ws, name: 'Read', scopes: ['read'] })).token;
  // ID-token sign-in only serves the default emulator project, so the member uses a broad PAT here;
  // the role check itself is asserted directly with authorize() in the first test.
  memberActor = member;
  memberToken = (await createApiToken(member, { workspaceId: ws, name: 'Member', scopes: ['read', 'issues:write', 'projects:write'] })).token;

  redirectHits = 0;
  receiverStatus = 200;
  receiver = createServer((req, res) => {
    if (req.url === '/redirect-target') {
      redirectHits++;
      res.writeHead(200).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ body: Buffer.concat(chunks).toString('utf8'), signature: String(req.headers['brainiac-signature']) });
      if (req.url === '/redirect') res.writeHead(302, { Location: redirectUrl }).end();
      else res.writeHead(receiverStatus).end('ignored');
    });
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const address = receiver.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP receiver');
  receiverUrl = `http://127.0.0.1:${address.port}`;
  redirectUrl = receiverUrl + '/redirect-target';
}, 30_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  if (receiver) await new Promise<void>((resolve, reject) => receiver.close((error) => error ? reject(error) : resolve()));
});

// The shared Functions emulator watches a different checkout. Invoke this branch's
// actual entry points against the local auth and database.
async function call<T>(path: string, method = 'GET', body?: unknown, token = adminToken) {
  const url = '/api/v1' + path;
  const request = {
    method, url, path: url.split('?')[0], body, socket: { remoteAddress: '127.0.0.1' },
    get: (header: string) => header.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined,
  } as unknown as Request;
  let status = 200;
  let result: unknown;
  const response = {
    set: () => response, vary: () => response,
    status(code: number) { status = code; return response; },
    json(data: unknown) { result = data; return response; },
  } as unknown as Response;
  await apiHandler(request, response);
  return { status, body: result as { data: T; error?: { code: string } } };
}

async function createHook(url = receiverUrl, targetTeam = privateTeam) {
  const response = await call<Webhook & { secret: string }>(base(), 'POST', {
    url, events: ['issue.created'], teamIds: [targetTeam],
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data;
}

function sourceEvent(id: string) {
  return { id, time: new Date().toISOString(), specversion: '1.0' as const, source: 'emulator-test' };
}

async function issueEvent(targetTeam: string, privateIssue = true) {
  const id = randomUUID();
  const ref = db.doc(`workspaces/${ws}/issues/${id}`);
  const before = await ref.get();
  await ref.create({
    id, teamId: targetTeam, teamPrivate: privateIssue, identifier: 'SEC-1', title: 'Confidential',
    description: 'Webhook body with Unicode 字', creatorId: admin.uid,
  });
  const after = await ref.get();
  const event = {
    ...sourceEvent(id), params: { ws, issueId: id }, data: { before, after },
  } as Parameters<typeof onIssueWritten.run>[0];
  await onIssueWritten.run(event);
  await onIssueWritten.run(event);
  return id;
}

async function jobFor(webhookId: string, sourceEventId: string) {
  const jobs = await webhookDeliveries.where('webhookId', '==', webhookId)
    .where('sourceEventId', '==', sourceEventId).limit(2).get();
  expect(jobs.size).toBe(1);
  return jobs.docs[0]!.ref;
}

function dispatch(id: string) {
  return deliverWebhook.run({ data: { id } } as Parameters<typeof deliverWebhook.run>[0]);
}

function signatureMatches(secret: string, request: (typeof received)[number]) {
  const fields = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(request.signature);
  expect(fields).not.toBeNull();
  expect(Math.abs(Date.now() - Number(fields![1]))).toBeLessThan(60_000);
  return createHmac('sha256', secret).update(`${fields![1]}.${request.body}`).digest('hex') === fields![2];
}

describe('outbound webhooks', () => {
  it('requires active admin membership and admin PAT scope, rejects unsafe URLs and verifies team tenancy', async () => {
    const input = { url: receiverUrl, events: ['issue.created'] };
    expect((await call(base(), 'POST', input, memberToken)).status).toBe(403);
    expect((await call(base(), 'GET', undefined, memberToken)).status).toBe(403);
    await expect(authorize(memberActor, ws, 'webhooks.manage')).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(authorize(admin, ws, 'webhooks.manage')).resolves.toBeTruthy();
    expect((await call(base(), 'POST', input, readToken)).status).toBe(403);
    expect((await call(`/workspaces/${otherWs}/webhooks`, 'POST', input)).status).toBe(403);
    expect((await call(base(), 'POST', { ...input, teamIds: ['missing-team'] })).status).toBe(404);
    for (const url of ['http://example.test', 'https://0x7f000001', 'https://metadata.google.internal.']) {
      expect((await call(base(), 'POST', { ...input, url })).status).toBe(400);
    }
    const openapi = await call('/openapi.json');
    const contract = (openapi.body as unknown as { paths: Record<string, { post?: Record<string, unknown> }> }).paths;
    expect(contract['/workspaces/{workspaceId}/webhooks']?.post?.['x-brainiac-permission']).toBe('webhooks.manage');
  });

  it('delivers a private issue, retries on failure, verifies signatures and filters delivery history', async () => {
    const hook = await createHook();
    const initial = await call<Webhook[]>(base());
    expect(initial.body.data.find(({ id }) => id === hook.id)).not.toHaveProperty('secret');
    const publicEvent = await issueEvent(teamId, false);
    expect((await webhookDeliveries.where('webhookId', '==', hook.id)
      .where('sourceEventId', '==', publicEvent).limit(1).get()).empty).toBe(true);
    const source = await issueEvent(privateTeam);
    const job = await jobFor(hook.id, source);
    receiverStatus = 503;
    await expect(dispatch(job.id)).rejects.toThrow('Webhook delivery will retry');
    expect((await job.get()).data()).toMatchObject({ attempts: 1, state: 'pending', statusCode: 503 });
    expect(signatureMatches(hook.secret, received.at(-1)!)).toBe(true);
    expect((await webhookCollection(ws).doc(hook.id).get()).get('consecutiveFailures')).toBe(0);

    const rotation = await call<{ id: string; secret: string }>(`${base()}/${hook.id}/rotate-secret`, 'POST');
    expect(rotation.status).toBe(201);
    expect(rotation.body.data.secret).not.toBe(hook.secret);
    receiverStatus = 200;
    const firstBody = received.at(-1)!.body;
    await dispatch(job.id);
    expect(received.at(-1)!.body).toBe(firstBody);
    expect(signatureMatches(rotation.body.data.secret, received.at(-1)!)).toBe(true);
    expect(signatureMatches(hook.secret, received.at(-1)!)).toBe(false);
    expect(JSON.parse(firstBody)).toMatchObject({
      id: source, event: 'issue.created', workspaceId: ws, data: { teamId: privateTeam, teamPrivate: true },
    });
    const count = received.length;
    await dispatch(job.id);
    expect(received).toHaveLength(count);
    // A running Functions emulator may enqueue its own delivery for the same write, so find this one.
    const history = await call<WebhookDelivery[]>(`${base()}/${hook.id}/deliveries?limit=20`);
    const delivered = history.body.data.find((d) => d.sourceEventId === source);
    expect(delivered).toMatchObject({ state: 'succeeded', attempts: 2, statusCode: 200, sourceEventId: source });
    expect(delivered).not.toHaveProperty('webhookBody');
    expect((await job.get()).data()).not.toHaveProperty('webhookBody');

    const changed = await call<Webhook>(`${base()}/${hook.id}`, 'PATCH', { events: ['comment.created'], enabled: false, teamIds: null });
    expect(changed.body.data).toMatchObject({ enabled: false, events: ['comment.created'] });
    expect(changed.body.data).not.toHaveProperty('teamIds');
    expect((await call(`${base()}/${hook.id}`, 'DELETE')).status).toBe(200);
    expect((await webhookSecret(hook.id).get()).exists).toBe(false);
    expect((await call(`${base()}/${hook.id}/deliveries`)).status).toBe(404);
  }, 15_000);

  it('queues comments and project updates and skips project counter writes', async () => {
    const hook = await createHook();
    const changed = await call(`${base()}/${hook.id}`, 'PATCH', { events: ['comment.created', 'project.updated'] });
    expect(changed.status).toBe(200);

    const issueId = await issueEvent(privateTeam);
    const comment = db.collection(`workspaces/${ws}/issues/${issueId}/comments`).doc();
    await comment.create({ id: comment.id, authorId: admin.uid, body: 'Private comment' });
    const commentEvent = {
      ...sourceEvent(randomUUID()), params: { ws, issueId, commentId: comment.id }, data: await comment.get(),
    } as Parameters<typeof onWebhookCommentCreated.run>[0];
    await onWebhookCommentCreated.run(commentEvent);
    await onWebhookCommentCreated.run(commentEvent);
    const commentJob = await jobFor(hook.id, commentEvent.id);
    await dispatch(commentJob.id);
    expect(JSON.parse(received.at(-1)!.body)).toMatchObject({
      event: 'comment.created', data: { id: comment.id, issueId, teamPrivate: true, body: 'Private comment' },
    });

    const project = db.collection(`workspaces/${ws}/projects`).doc();
    await project.create({ name: 'Before', teamIds: [privateTeam], private: true, issueCount: 0 });
    const before = await project.get();
    await project.update({ issueCount: 1 });
    const counters = await project.get();
    const projectEvent = {
      ...sourceEvent(randomUUID()), params: { ws, projectId: project.id }, data: { before, after: counters },
    } as Parameters<typeof onWebhookProjectUpdated.run>[0];
    await onWebhookProjectUpdated.run(projectEvent);
    expect((await webhookDeliveries.where('webhookId', '==', hook.id)
      .where('sourceEventId', '==', projectEvent.id).limit(1).get()).empty).toBe(true);

    await project.update({ name: 'After', teamIds: [] });
    const updateEvent = {
      ...projectEvent, id: randomUUID(), data: { before: counters, after: await project.get() },
    } as Parameters<typeof onWebhookProjectUpdated.run>[0];
    await onWebhookProjectUpdated.run(updateEvent);
    const projectJob = await jobFor(hook.id, updateEvent.id);
    await dispatch(projectJob.id);
    expect(JSON.parse(received.at(-1)!.body)).toMatchObject({
      event: 'project.updated', data: { id: project.id, name: 'After', private: true },
    });
    expect((await call(`${base()}/${hook.id}`, 'DELETE')).status).toBe(200);
  });

  it('rejects rebinding at send time and ignores redirects', async () => {
    const external = await createHook('https://receiver.test/hook');
    const redirect = await createHook(receiverUrl + '/redirect');
    const source = await issueEvent(privateTeam);
    const [blockedJob, redirectJob] = await Promise.all([jobFor(external.id, source), jobFor(redirect.id, source)]);
    const resolve = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]);
    await expect(attemptWebhookDelivery(blockedJob.id, resolve)).resolves.toBe('done');
    expect(resolve).toHaveBeenCalledOnce();
    expect((await blockedJob.get()).data()).toMatchObject({ state: 'failed', error: 'blocked_destination' });
    expect((await webhookCollection(ws).doc(external.id).get()).get('consecutiveFailures')).toBe(1);
    await expect(dispatch(redirectJob.id)).rejects.toThrow('Webhook delivery will retry');
    expect((await redirectJob.get()).get('statusCode')).toBe(302);
    expect(redirectHits).toBe(0);
    expect((await call(`${base()}/${external.id}`, 'DELETE')).status).toBe(200);
    expect((await call(`${base()}/${redirect.id}`, 'DELETE')).status).toBe(200);
  });

  it('auto-disables after the 50th failed delivery and writes one admin-readable audit record', async () => {
    const hook = await createHook();
    const hookRef = webhookCollection(ws).doc(hook.id);
    await hookRef.update({ consecutiveFailures: 49 });
    const job = await jobFor(hook.id, await issueEvent(privateTeam));
    receiverStatus = 503;
    try {
      for (let n = 1; n < 6; n++) {
        await expect(dispatch(job.id)).rejects.toThrow('Webhook delivery will retry');
        expect((await job.get()).get('attempts')).toBe(n);
      }
      await dispatch(job.id);
      await dispatch(job.id);
    } finally {
      receiverStatus = 200;
    }
    expect((await job.get()).data()).toMatchObject({ attempts: 6, state: 'failed' });
    expect((await hookRef.get()).data()).toMatchObject({ enabled: false, consecutiveFailures: 50 });
    const audit = await db.collection(`workspaces/${ws}/auditLogs`).where('targetId', '==', hook.id)
      .where('action', '==', 'webhook.auto_disabled').limit(2).get();
    expect(audit.docs.map((doc) => doc.get('metadata'))).toEqual([{ consecutiveFailures: 50 }]);
    const enabled = await call<Webhook>(`${base()}/${hook.id}`, 'PATCH', { enabled: true });
    expect(enabled.body.data).toMatchObject({ enabled: true, consecutiveFailures: 0, disabledAt: null });
    expect((await call(`${base()}/${hook.id}`, 'DELETE')).status).toBe(200);
  }, 15_000);

  it('cancels a queued private issue after the creator loses admin access', async () => {
    const hook = await createHook();
    const job = await jobFor(hook.id, await issueEvent(privateTeam));
    const before = received.length;
    const membership = db.doc(`workspaces/${ws}/members/${admin.uid}`);
    await membership.update({ role: 'member' });
    try {
      await dispatch(job.id);
      expect((await job.get()).data()).toMatchObject({ state: 'canceled', attempts: 0, error: 'creator_access_revoked' });
      expect(received).toHaveLength(before);
    } finally {
      await membership.update({ role: 'admin' });
    }
  });
});
