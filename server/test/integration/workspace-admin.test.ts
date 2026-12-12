import { expect, it } from 'vitest';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { deleteWorkspace } from '../../src/services/workspace-delete.js';
import { myDashboard } from '../../src/services/dashboard.js';
import { acceptInvite, createInvite, createTeam, createWorkspace, declineInvite, listMyInvites, setTeamMember } from '../../src/services/workspaces.js';
import { propagateWorkspaceName } from '../../src/triggers/workspaces.js';

async function user(name: string): Promise<Actor> {
  const record = await auth.createUser({ email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`, emailVerified: true, password: 'fixture-password' });
  return { uid: record.uid, email: record.email!, via: 'web' };
}

async function setup() {
  const owner = await user('owner');
  const slug = `adm-${crypto.randomUUID().slice(0, 8)}`;
  const { workspaceId, teamId } = await createWorkspace(owner, { name: 'Admin tests', slug, kind: 'organization' });
  return { owner, workspaceId, teamId, slug };
}

const member = (ws: string, uid: string) => db.doc(`workspaces/${ws}/members/${uid}`).get();

it('invites straight into a private team, and guests get only the named teams', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const { teamId: secret } = await createTeam(owner, { workspaceId, name: 'Secret', key: 'SEC', private: true });
  const [alice, gus] = await Promise.all([user('alice'), user('gus')]);

  const a = await createInvite(owner, { workspaceId, email: alice.email, role: 'member', teamIds: [secret] });
  await acceptInvite(alice, { workspaceId, inviteId: a.inviteId });
  expect(((await member(workspaceId, alice.uid)).get('teamIds') as string[]).sort()).toEqual([teamId, secret].sort());
  expect((await db.doc(`workspaces/${workspaceId}/teams/${secret}`).get()).get('memberIds')).toContain(alice.uid);

  const g = await createInvite(owner, { workspaceId, email: gus.email, role: 'guest', teamIds: [secret] });
  await acceptInvite(gus, { workspaceId, inviteId: g.inviteId });
  expect((await member(workspaceId, gus.uid)).get('teamIds')).toEqual([secret]);

  await expect(createInvite(owner, { workspaceId, email: 'x@example.test', role: 'member', teamIds: ['nope'] })).rejects.toThrow(/Unknown team/);
});

it('re-inviting adds teams to the pending invite', async () => {
  const { owner, workspaceId } = await setup();
  const { teamId: ops } = await createTeam(owner, { workspaceId, name: 'Ops', key: 'OPS', private: true });
  const first = await createInvite(owner, { workspaceId, email: 'bob@example.test', role: 'member' });
  const again = await createInvite(owner, { workspaceId, email: 'bob@example.test', role: 'member', teamIds: [ops] });
  expect(again).toEqual({ inviteId: first.inviteId, existing: true });
  expect((await db.doc(`workspaces/${workspaceId}/invites/${first.inviteId}`).get()).get('teamIds')).toEqual([ops]);
});

it('the invitee sees the invite after signing in, and can decline it', async () => {
  const { owner, workspaceId } = await setup();
  const [dana, eve] = await Promise.all([user('dana'), user('eve')]);
  const inv = await createInvite(owner, { workspaceId, email: dana.email, role: 'member' });
  expect((await listMyInvites(dana)).map((i) => i.inviteId)).toEqual([inv.inviteId]);
  await expect(declineInvite(eve, { workspaceId, inviteId: inv.inviteId })).rejects.toThrow(/Invite not found/);
  await declineInvite(dana, { workspaceId, inviteId: inv.inviteId });
  expect(await listMyInvites(dana)).toEqual([]);
  expect((await db.doc(`workspaces/${workspaceId}/invites/${inv.inviteId}`).get()).get('declinedAt')).toEqual(expect.any(Number));
  await expect(acceptInvite(dana, { workspaceId, inviteId: inv.inviteId })).rejects.toThrow(/Invite not found/);
  expect((await member(workspaceId, dana.uid)).exists).toBe(false);
});

it('admins add and remove team members; members cannot', async () => {
  const { owner, workspaceId } = await setup();
  const { teamId: secret } = await createTeam(owner, { workspaceId, name: 'Secret', key: 'SEC', private: true });
  const alice = await user('alice');
  const inv = await createInvite(owner, { workspaceId, email: alice.email, role: 'member' });
  await acceptInvite(alice, { workspaceId, inviteId: inv.inviteId });

  await expect(setTeamMember(alice, { workspaceId, teamId: secret, userId: alice.uid, member: true })).rejects.toThrow();
  await setTeamMember(owner, { workspaceId, teamId: secret, userId: alice.uid, member: true });
  expect((await member(workspaceId, alice.uid)).get('teamIds')).toContain(secret);
  expect((await db.doc(`workspaces/${workspaceId}/teams/${secret}`).get()).get('memberIds')).toContain(alice.uid);

  await setTeamMember(owner, { workspaceId, teamId: secret, userId: alice.uid, member: false });
  expect((await member(workspaceId, alice.uid)).get('teamIds')).not.toContain(secret);
  expect((await db.doc(`workspaces/${workspaceId}/teams/${secret}`).get()).get('memberIds')).not.toContain(alice.uid);
  await expect(setTeamMember(owner, { workspaceId, teamId: 'missing', userId: alice.uid, member: true })).rejects.toThrow(/Team not found/);
});

it('renames propagate to every member\'s workspace list', async () => {
  const { owner, workspaceId } = await setup();
  const alice = await user('alice');
  const inv = await createInvite(owner, { workspaceId, email: alice.email, role: 'member' });
  await acceptInvite(alice, { workspaceId, inviteId: inv.inviteId });
  await db.doc(`workspaces/${workspaceId}`).update({ name: 'Renamed Co' });
  await propagateWorkspaceName(workspaceId, 'Renamed Co');
  for (const uid of [owner.uid, alice.uid]) {
    expect((await db.doc(`users/${uid}/memberships/${workspaceId}`).get()).get('name')).toBe('Renamed Co');
  }
});

it('only the owner can delete, with the exact URL key, and everything goes', async () => {
  const { owner, workspaceId, teamId, slug } = await setup();
  const [admin, invitee] = await Promise.all([user('admin'), user('invitee')]);
  const inv = await createInvite(owner, { workspaceId, email: admin.email, role: 'admin' });
  await acceptInvite(admin, { workspaceId, inviteId: inv.inviteId });
  const pending = await createInvite(owner, { workspaceId, email: invitee.email, role: 'member' });
  await db.doc(`workspaces/${workspaceId}/issues/i1`).set({ id: 'i1', teamId, title: 'x' });
  await db.doc(`workspaces/${workspaceId}/issues/i1/comments/c1`).set({ id: 'c1' });
  await db.doc(`users/${admin.uid}/notifications/n1`).set({ workspaceId, title: 'x' });
  await db.doc(`_server/integrationSync/items/${workspaceId}__i1`).set({ workspaceId });
  const records = [`_server/approvals/items/a-${workspaceId}`, `_server/oauth/grants/g-${workspaceId}`, `_server/cycles/counters/${workspaceId}.${teamId}`];
  for (const path of records) await db.doc(path).set({ workspaceId });
  await db.doc('_server/cycles/counters/another-workspace.t').set({ number: 1 });

  await expect(deleteWorkspace(admin, { workspaceId, confirmSlug: slug })).rejects.toThrow();
  await expect(deleteWorkspace(owner, { workspaceId, confirmSlug: 'wrong' })).rejects.toThrow(/URL key/);
  expect((await db.doc(`workspaces/${workspaceId}`).get()).exists).toBe(true);

  await deleteWorkspace(owner, { workspaceId, confirmSlug: slug });
  expect((await db.doc(`workspaces/${workspaceId}`).get()).exists).toBe(false);
  expect((await db.doc(`workspaces/${workspaceId}/issues/i1/comments/c1`).get()).exists).toBe(false);
  expect((await db.collection(`workspaces/${workspaceId}/members`).limit(1).get()).empty).toBe(true);
  for (const uid of [owner.uid, admin.uid]) expect((await db.doc(`users/${uid}/memberships/${workspaceId}`).get()).exists).toBe(false);
  expect((await db.doc(`users/${admin.uid}/notifications/n1`).get()).exists).toBe(false);
  expect((await db.doc(`_server/integrationSync/items/${workspaceId}__i1`).get()).exists).toBe(false);
  expect((await db.doc(`_server/slugs/workspaces/${slug}`).get()).exists).toBe(false);
  for (const path of records) expect((await db.doc(path).get()).exists).toBe(false);
  expect((await db.doc('_server/cycles/counters/another-workspace.t').get()).exists).toBe(true);
  expect((await db.doc(`_server/inviteIndex/emails/${encodeURIComponent(invitee.email!)}/inviteEntries/${workspaceId}`).get()).exists).toBe(false);
  await expect(acceptInvite(invitee, { workspaceId, inviteId: pending.inviteId })).rejects.toThrow(/Invite not found/);

  // The URL key is free again.
  await expect(createWorkspace(owner, { name: 'Again', slug, kind: 'organization' })).resolves.toBeTruthy();
});

it('the all-workspaces dashboard lists my issues and projects across workspaces, respecting team privacy', async () => {
  const a = await setup();
  const b = await setup();
  const me = await user('me');
  for (const w of [a, b]) {
    const inv = await createInvite(w.owner, { workspaceId: w.workspaceId, email: me.email, role: 'member' });
    await acceptInvite(me, { workspaceId: w.workspaceId, inviteId: inv.inviteId });
  }
  const { teamId: secret } = await createTeam(a.owner, { workspaceId: a.workspaceId, name: 'Secret', key: 'SEC', private: true });
  const issue = (ws: string, id: string, teamId: string, teamPrivate: boolean, extra: Record<string, unknown> = {}) =>
    db.doc(`workspaces/${ws}/issues/${id}`).set({
      id, teamId, teamPrivate, identifier: id.toUpperCase(), title: id, statusId: 's', statusCategory: 'started', priority: 2,
      assigneeIds: [me.uid], archivedAt: null, deletedAt: null, draft: false, updatedAt: Date.now(), ...extra,
    });
  await issue(a.workspaceId, 'a1', a.teamId, false);
  await issue(a.workspaceId, 'a2', secret, true); // private team I'm not in
  await issue(b.workspaceId, 'b1', b.teamId, false, { external: { provider: 'linear', integrationId: 'x', linkId: 'y', id: 'r', identifier: 'MOB-1', url: 'https://linear.app/x' } });
  await db.doc(`workspaces/${b.workspaceId}/projects/p1`).set({ id: 'p1', name: 'Launch', state: 'started', archivedAt: null, private: false, issueCount: 4, completedIssueCount: 1 });
  await db.doc(`workspaces/${b.workspaceId}/projects/p2`).set({ id: 'p2', name: 'Hidden', state: 'started', archivedAt: null, private: true, memberIds: [] });

  const { workspaces } = await myDashboard(me);
  const byId = new Map(workspaces.map((w) => [w.id, w]));
  expect(byId.get(a.workspaceId)!.issues.map((i) => i.id)).toEqual(['a1']);
  expect(byId.get(b.workspaceId)!.issues[0]!.external).toEqual({ provider: 'linear', identifier: 'MOB-1', url: 'https://linear.app/x' });
  expect(byId.get(b.workspaceId)!.projects.map((p) => p.name)).toEqual(['Launch']);

  await setTeamMember(a.owner, { workspaceId: a.workspaceId, teamId: secret, userId: me.uid, member: true });
  const again = await myDashboard(me);
  expect(again.workspaces.find((w) => w.id === a.workspaceId)!.issues.map((i) => i.id).sort()).toEqual(['a1', 'a2']);
});
