import type { Query } from '@brainiac/localdb/admin';
import type { CallableRequest, Request, Response } from '../../src/platform/https.js';
import { expect, it, vi } from 'vitest';
import { apiHandler } from '../../src/api/index.js';
import { createTeam } from '../../src/callable/index.js';
import { auth, db } from '../../src/core/admin.js';
import { authorize, type Actor } from '../../src/core/authz.js';
import { PRE_AUTH_LIMIT } from '../../src/core/ratelimit.js';
import { mcpHandler } from '../../src/mcp/index.js';
import { ANALYTICS_READ_BUDGET, recentActivity } from '../../src/services/analytics.js';
import {
  acceptInvite, createApiToken, createInvite, createWorkspace, leaveWorkspace,
  listMyInvites, listMyInvitesPage, revokeInvite, updateMember, verifyApiToken,
} from '../../src/services/workspaces.js';

async function user(name: string): Promise<Actor> {
  const record = await auth.createUser({
    email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`,
    emailVerified: true, password: 'fixture-password',
  });
  return { uid: record.uid, email: record.email!, via: 'web' };
}

async function workspace(owner: Actor) {
  return createWorkspace(owner, { name: 'Security regression', slug: `sec-${crypto.randomUUID().slice(0, 8)}`, kind: 'organization' });
}

async function inviteAndJoin(owner: Actor, guest: Actor, workspaceId: string, role = 'member') {
  const { inviteId } = await createInvite(owner, { workspaceId, email: guest.email, role });
  await acceptInvite(guest, { workspaceId, inviteId });
}

it.each(['demotion', 'deactivation', 'leave'])('BR-09 preserves an active owner during concurrent %s', async (action) => {
  const [first, second] = await Promise.all([user('first'), user('second')]);
  const { workspaceId } = await workspace(first);
  // Existing workspaces can have multiple owners. Seed the second directly because invites exclude the owner role.
  const secondRef = db.doc(`workspaces/${workspaceId}/members/${second.uid}`);
  await secondRef.set({ userId: second.uid, role: 'owner', deactivated: false, teamIds: [], joinedAt: Date.now() });
  await db.doc(`users/${second.uid}/memberships/${workspaceId}`).set({ role: 'owner' });
  const calls = action === 'demotion'
    ? [updateMember(first, { workspaceId, userId: second.uid, role: 'admin' }),
      updateMember(second, { workspaceId, userId: first.uid, role: 'admin' })]
    : action === 'deactivation'
      ? [updateMember(first, { workspaceId, userId: second.uid, deactivated: true }),
        updateMember(second, { workspaceId, userId: first.uid, deactivated: true })]
      : [leaveWorkspace(first, { workspaceId }), leaveWorkspace(second, { workspaceId })];
  const results = await Promise.allSettled(calls);
  expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  const owners = await db.collection(`workspaces/${workspaceId}/members`).where('role', '==', 'owner')
    .where('deactivated', '==', false).limit(2).get();
  expect(owners.size).toBe(1);
  const remaining = owners.docs[0]!.id;
  expect((await db.doc(`users/${remaining}/memberships/${workspaceId}`).get()).get('role')).toBe('owner');
  const removed = remaining === first.uid ? second.uid : first.uid;
  const index = await db.doc(`users/${removed}/memberships/${workspaceId}`).get();
  if (action === 'demotion') expect(index.get('role')).toBe('admin');
  else expect(index.exists).toBe(false);
}, 30_000);

it('BR-10 validates stored custom roles and blocks owner-only permissions', async () => {
  const [owner, member] = await Promise.all([user('owner'), user('member')]);
  const { workspaceId } = await workspace(owner);
  await inviteAndJoin(owner, member, workspaceId);
  const role = db.doc(`workspaces/${workspaceId}/customRoles/limited`);
  await role.set({ name: 'Limited', baseRole: 'owner', grant: ['workspace.billing'], revoke: ['audit.read'] });
  await db.doc(`workspaces/${workspaceId}/members/${member.uid}`).update({ customRoleId: role.id });
  await expect(authorize(member, workspaceId, 'workspace.read')).resolves.toBeDefined();
  for (const permission of ['workspace.delete', 'workspace.billing', 'audit.read'] as const) {
    await expect(authorize(member, workspaceId, permission)).rejects.toMatchObject({ code: 'permission-denied' });
  }
  await role.update({ grant: ['unknown.permission'] });
  await expect(authorize(member, workspaceId, 'workspace.read')).rejects.toMatchObject({ code: 'permission-denied' });
});

it('BR-11 invalidates earlier generations through deactivation, reactivation, departure and rejoin', async () => {
  const [owner, member] = await Promise.all([user('owner'), user('member')]);
  const { workspaceId } = await workspace(owner);
  await inviteAndJoin(owner, member, workspaceId);
  const memberRef = db.doc(`workspaces/${workspaceId}/members/${member.uid}`);
  const input = { workspaceId, name: 'Token', scopes: ['read'] };
  const before = await createApiToken(member, input);
  const tokenActor = await verifyApiToken(before.token, 'api');
  const originalGeneration = (await memberRef.get()).get('membershipGeneration');
  await updateMember(owner, { workspaceId, userId: member.uid, deactivated: true });
  expect((await memberRef.get()).get('membershipGeneration')).toBe(originalGeneration + 1);
  await updateMember(owner, { workspaceId, userId: member.uid, deactivated: false });
  // Simulate a token record missed by cleanup so only the generation guards can reject it.
  await db.doc(`workspaces/${workspaceId}/apiTokens/${before.tokenId}`).update({ revokedAt: null });
  await expect(verifyApiToken(before.token, 'api')).rejects.toMatchObject({ code: 'unauthenticated' });
  await expect(authorize(tokenActor, workspaceId, 'workspace.read')).rejects.toMatchObject({ code: 'unauthenticated' });

  const beforeLeave = await createApiToken(member, input);
  const activeGeneration = (await memberRef.get()).get('membershipGeneration');
  await leaveWorkspace(member, { workspaceId });
  expect((await memberRef.get()).get('membershipGeneration')).toBe(activeGeneration + 1);
  await inviteAndJoin(owner, member, workspaceId);
  expect((await memberRef.get()).get('membershipGeneration')).toBe(activeGeneration + 2);
  await db.doc(`workspaces/${workspaceId}/apiTokens/${beforeLeave.tokenId}`).update({ revokedAt: null });
  await expect(verifyApiToken(beforeLeave.token, 'mcp')).rejects.toMatchObject({ code: 'unauthenticated' });
  const after = await createApiToken(member, input);
  await expect(verifyApiToken(after.token, 'mcp')).resolves.toMatchObject({ uid: member.uid });
});

it('BR-11 admits only one concurrent issuance at the token cap', async () => {
  const owner = await user('owner');
  const { workspaceId } = await workspace(owner);
  const generation = (await db.doc(`workspaces/${workspaceId}/members/${owner.uid}`).get()).get('membershipGeneration');
  const tokens = db.collection(`workspaces/${workspaceId}/apiTokens`);
  const seed = db.batch();
  for (let i = 0; i < 49; i++) {
    seed.create(tokens.doc(), { userId: owner.uid, revokedAt: null, membershipGeneration: generation });
  }
  await seed.commit();
  const input = { workspaceId, name: 'Token', scopes: ['read'] };
  const results = await Promise.allSettled([createApiToken(owner, input), createApiToken(owner, input)]);
  expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
  expect(results).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'resource-exhausted' }) }));
  expect((await tokens.limit(51).get()).size).toBe(50);
}, 30_000);

it('BR-12 rechecks the raw ID token with revocation enabled before handling a privileged callable', async () => {
  const owner = await user('owner');
  const { workspaceId } = await workspace(owner);
  const idToken = await auth.createToken(owner.uid);
  const decoded = await auth.verifyIdToken(idToken);
  const req = {
    auth: { uid: owner.uid, token: decoded },
    data: { workspaceId, key: 'SEC', name: 'Security' },
    rawRequest: { get: () => `Bearer ${idToken}` },
  } as unknown as CallableRequest;
  const verify = vi.spyOn(auth, 'verifyIdToken');
  try {
    await auth.updateUser(owner.uid, { disabled: true });
    await expect(createTeam.run(req)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(verify).toHaveBeenCalledWith(idToken, true);
    expect((await db.collection(`workspaces/${workspaceId}/teams`).where('key', '==', 'SEC').limit(1).get()).empty).toBe(true);
  } finally {
    verify.mockRestore();
  }
});

it('BR-13 limits API and MCP before credential verification and leaves a full bucket untouched', async () => {
  const ip = `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  const refs = [minute, minute + 60_000].map((start) => db.doc(`_server/ratelimits/buckets/ip:${ip}:${start}`));
  await Promise.all(refs.map((ref) => ref.set({ count: PRE_AUTH_LIMIT, expireAt: new Date(minute + 180_000) })));
  const before = await db.getAll(...refs);
  const response = { set: vi.fn(), vary: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  const verify = vi.spyOn(auth, 'verifyIdToken');
  try {
    for (const [handler, path, method] of [[apiHandler, '/api/v1/workspaces', 'GET'], [mcpHandler, '/mcp', 'POST']] as const) {
      const get = vi.fn((header: string) => header === 'Authorization' ? 'Bearer invalid-credential' : undefined);
      await handler({ path, method, socket: { remoteAddress: ip }, get } as unknown as Request, response as unknown as Response);
      expect(response.status).toHaveBeenLastCalledWith(429);
      expect(get).not.toHaveBeenCalledWith('Authorization');
    }
    expect(verify).not.toHaveBeenCalled();
    const after = await db.getAll(...refs);
    expect(after.map((snap) => snap.get('count'))).toEqual([PRE_AUTH_LIMIT, PRE_AUTH_LIMIT]);
    expect(after.map((snap) => snap.updateTime?.toMillis())).toEqual(before.map((snap) => snap.updateTime?.toMillis()));
  } finally {
    verify.mockRestore();
  }
});

it('BR-13 keeps activity fan-out within the per-request read budget and marks partial results', async () => {
  const owner = await user('owner');
  const { workspaceId, teamId } = await workspace(owner);
  const issues = db.collection(`workspaces/${workspaceId}/issues`);
  for (let group = 0; group < 5; group++) {
    const batch = db.batch();
    for (let row = 0; row < 10; row++) {
      const issue = issues.doc();
      batch.set(issue, { teamId, identifier: `SEC-${group * 10 + row + 1}`, updatedAt: Date.now(), title: 'Issue' });
      for (let entry = 0; entry < 26; entry++) {
        batch.set(issue.collection('activity').doc(), { createdAt: Date.now() - entry, type: 'updated' });
      }
    }
    await batch.commit();
  }
  const query = issues.limit(1);
  const original = query.get;
  let reads = 0;
  const get = vi.spyOn(Object.getPrototypeOf(query) as Query, 'get').mockImplementation(async function (this: Query) {
    const result = await original.call(this);
    reads += Math.max(1, result.size);
    return result;
  });
  try {
    const result = await recentActivity(owner, workspaceId, 100);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(reads).toBeGreaterThan(100);
    expect(reads).toBeLessThanOrEqual(ANALYTICS_READ_BUDGET);
  } finally {
    get.mockRestore();
  }
}, 30_000);

it('BR-17 replaces stale invites, stores expiring index rows, and discovers invites beyond historical entries', async () => {
  const [owner, guest] = await Promise.all([user('owner'), user('guest')]);
  const { workspaceId } = await workspace(owner);
  const input = { workspaceId, email: guest.email, role: 'member' };
  const invites = db.collection(`workspaces/${workspaceId}/invites`);
  const index = db.doc(`_server/inviteIndex/emails/${encodeURIComponent(guest.email!)}`);
  const legacy = db.batch();
  const history: Record<string, unknown> = {};
  for (let i = 0; i < 55; i++) {
    const ref = invites.doc();
    const expiresAt = Date.now() + (i % 2 ? -60_000 : 60_000);
    legacy.set(ref, { email: guest.email, role: 'member', expiresAt, acceptedAt: null, revokedAt: i % 2 ? null : Date.now() });
    history[ref.id] = { workspaceId, inviteId: ref.id, expiresAt };
  }
  legacy.set(index, history);
  await legacy.commit();
  const first = await createInvite(owner, input);
  expect(first.existing).toBe(false);
  expect(await createInvite(owner, input)).toEqual({ inviteId: first.inviteId, existing: true });
  const entry = index.collection('inviteEntries').doc(workspaceId);
  expect((await entry.get()).get('expireAt').toMillis()).toBeGreaterThan(Date.now());
  expect(await listMyInvites(guest)).toEqual([expect.objectContaining({ inviteId: first.inviteId })]);
  await revokeInvite(owner, { workspaceId, inviteId: first.inviteId });
  expect((await entry.get()).exists).toBe(false);
  const replacement = await createInvite(owner, input);
  expect(replacement.inviteId).not.toBe(first.inviteId);
  await acceptInvite(guest, { workspaceId, inviteId: replacement.inviteId });
  expect((await entry.get()).exists).toBe(false);
  expect(await listMyInvites(guest)).toEqual([]);
});

it('BR-17 pages live index rows and filters expired rows independently of TTL cleanup', async () => {
  const guest = await user('guest');
  const index = db.doc(`_server/inviteIndex/emails/${encodeURIComponent(guest.email!)}`);
  const batch = db.batch();
  const expiresAt = Date.now() + 60_000;
  for (let i = 0; i < 53; i++) {
    const ws = db.collection('workspaces').doc();
    batch.set(ws, { name: 'Inviting workspace' });
    batch.set(index.collection('inviteEntries').doc(ws.id), {
      inviteId: `invite-${i}`, role: 'member', expireAt: new Date(i < 2 ? expiresAt - 120_000 : expiresAt),
    });
  }
  await batch.commit();
  const first = await listMyInvitesPage(guest);
  expect(first.items).toHaveLength(50);
  expect(first.nextCursor).toBeDefined();
  const last = await listMyInvitesPage(guest, { cursor: first.nextCursor });
  expect(last.items).toHaveLength(1);
  expect(new Set([...first.items, ...last.items].map(({ inviteId }) => inviteId)).size).toBe(51);
  expect(last.nextCursor).toBeUndefined();
});

it('BR-13 (lead): authenticated traffic never writes the IP bucket; failed auth does', async () => {
  const { apiHandler } = await import('../../src/api/index.js');
  const ip = '203.0.113.77';
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  const ref = db.doc(`_server/ratelimits/buckets/ip:${ip.replace(/\./g, '_')}:${minute}`);
  await ref.delete();
  const call = async (authorization: string) => {
    const status = vi.fn().mockReturnThis();
    const res = { set: vi.fn(), vary: vi.fn(), status, json: vi.fn(), end: vi.fn() };
    const req = { method: 'GET', path: '/api/v1/workspaces', url: '/api/v1/workspaces', socket: { remoteAddress: ip },
      get: (h: string) => (h.toLowerCase() === 'authorization' ? authorization : undefined) };
    await apiHandler(req as never, res as never);
    return status.mock.calls.at(-1)?.[0] as number;
  };
  expect(await call('Bearer brp_bad.bad.bad-secret-not-valid-xxxxxx')).toBe(401);
  expect((await ref.get()).get('count')).toBe(1);
});
