// Run with `npm run test:rules` (starts the Firestore emulator for the length of the test).
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collectionGroup, doc, getDoc, getDocs, query, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

let env;
const as = (uid, email = `${uid}@example.test`, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
const now = () => Date.now();
const member = (uid, role, extra = {}) => ({ userId: uid, role, customRoleId: null, displayName: uid, email: `${uid}@example.test`, photoURL: null, joinedAt: now(), teamIds: [], deactivated: false, membershipGeneration: 1, ...extra });
const invite = (id, email, role, extra = {}) => ({ id, email, role, invitedBy: 'olive', workspaceName: 'Acme', createdAt: now(), expiresAt: now() + 86_400_000, acceptedAt: null, revokedAt: null, teamIds: [], projectAccess: 'all', projectIds: [], ...extra });

function found(db, uid) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'workspaces/w'), { id: 'w', name: 'Acme', ownerId: uid });
  batch.set(doc(db, `workspaces/w/members/${uid}`), member(uid, 'owner', { teamIds: ['t'] }));
  batch.set(doc(db, 'workspaces/w/teams/t'), { id: 't', name: 'Core', key: 'CORE', issueCounter: 0, private: false });
  batch.set(doc(db, 'workspaces/w/statuses/s'), { teamId: 't', name: 'Todo', category: 'unstarted', color: '#000000', position: 1, description: '' });
  batch.set(doc(db, 'workspaces/w/labels/l'), { name: 'bug' });
  batch.set(doc(db, `users/${uid}/memberships/w`), { workspaceId: 'w', role: 'owner' });
  return batch.commit();
}

function accept(uid, inviteId, role, extra = {}) {
  const db = as(uid);
  const batch = writeBatch(db);
  batch.update(doc(db, `workspaces/w/invites/${inviteId}`), { acceptedAt: now(), acceptedBy: uid });
  batch.set(doc(db, `workspaces/w/members/${uid}`), member(uid, role, { inviteId, projectAccess: 'all', ...extra }));
  return batch.commit();
}

const sendInvite = (from, id, role, email) => setDoc(doc(as(from), `workspaces/w/invites/${id}`), invite(id, email, role, { invitedBy: from }));

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-vbot', firestore: { rules: readFileSync('firestore.team.rules', 'utf8') } });
});
afterAll(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await found(as('olive'), 'olive');
});

describe('workspaces', () => {
  it('can be created by anyone, but not taken over', async () => {
    await assertFails(setDoc(doc(as('eve'), 'workspaces/w/members/eve'), member('eve', 'owner')));
    await assertFails(getDoc(doc(as('eve'), 'workspaces/w')));
    await assertFails(updateDoc(doc(as('eve'), 'workspaces/w'), { ownerId: 'eve' }));
  });
});

describe('invitations', () => {
  it('lets the invited person, and only them, find and accept', async () => {
    await assertSucceeds(sendInvite('olive', 'i1', 'member', 'mia@example.test'));
    await assertSucceeds(getDocs(query(collectionGroup(as('mia'), 'invites'), where('email', '==', 'mia@example.test'))));
    await assertFails(accept('eve', 'i1', 'member'));
    await assertFails(accept('mia', 'i1', 'admin'));
    await assertSucceeds(accept('mia', 'i1', 'member'));
    await assertSucceeds(getDoc(doc(as('mia'), 'workspaces/w')));
  });

  it('refuses a revoked invitation and an unverified email', async () => {
    await sendInvite('olive', 'i2', 'member', 'mia@example.test');
    const db = as('mia', 'mia@example.test', false);
    await assertFails(getDoc(doc(db, 'workspaces/w/invites/i2')));
    await assertSucceeds(updateDoc(doc(as('olive'), 'workspaces/w/invites/i2'), { revokedAt: now() }));
    await assertFails(accept('mia', 'i2', 'member'));
  });
});

describe('roles', () => {
  beforeEach(async () => {
    for (const [uid, role] of [['ada', 'admin'], ['mia', 'member'], ['vic', 'viewer']]) {
      await sendInvite('olive', uid, role, `${uid}@example.test`);
      await accept(uid, uid, role);
    }
  });

  it('limits who can invite whom', async () => {
    await assertFails(sendInvite('mia', 'x', 'member', 'x@example.test'));
    await assertFails(sendInvite('ada', 'y', 'admin', 'y@example.test'));
    await assertSucceeds(sendInvite('ada', 'z', 'member', 'z@example.test'));
  });

  it('limits role changes', async () => {
    await assertFails(updateDoc(doc(as('mia'), 'workspaces/w/members/mia'), { role: 'admin' }));
    await assertFails(updateDoc(doc(as('ada'), 'workspaces/w/members/olive'), { role: 'member' }));
    await assertFails(updateDoc(doc(as('ada'), 'workspaces/w/members/mia'), { role: 'admin' }));
    await assertSucceeds(updateDoc(doc(as('ada'), 'workspaces/w/members/mia'), { role: 'guest' }));
    await assertFails(updateDoc(doc(as('olive'), 'workspaces/w/members/olive'), { deactivated: true, teamIds: [] }));
  });

  it('cuts off a removed person, even with an older invitation', async () => {
    await sendInvite('olive', 'old', 'member', 'vic@example.test');
    await assertSucceeds(updateDoc(doc(as('olive'), 'workspaces/w/members/vic'), { deactivated: true, deactivatedAt: now() + 1000 }));
    await assertFails(getDoc(doc(as('vic'), 'workspaces/w')));
    await assertFails(accept('vic', 'old', 'member'));
  });

  it('keeps viewers read-only', async () => {
    await assertFails(setDoc(doc(as('vic'), 'workspaces/w/labels/new'), { name: 'x' }));
    await assertSucceeds(setDoc(doc(as('mia'), 'workspaces/w/labels/new'), { name: 'x' }));
  });
});
