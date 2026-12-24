/** Server-side regression tests for T-SEC-REVIEW high findings (BR-02, BR-03, BR-04). */
import { beforeAll, describe, expect, it } from 'vitest';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { createDocument, getDocument } from '../../src/services/documents.js';
import { createIssue } from '../../src/services/issues.js';
import { createProject, updateProject } from '../../src/services/projects.js';
import { createTeam, createWorkspace, updateMember } from '../../src/services/workspaces.js';

let owner: Actor;
let insider: Actor; // member of the private team
let outsiderMember: Actor; // workspace member, not in the private team
let ws: string;
let privateTeam: string;

async function addMember(user: Actor, teamIds: string[]) {
  await db.doc(`workspaces/${ws}/members/${user.uid}`).set({
    userId: user.uid, role: 'member', customRoleId: null, displayName: user.email, email: user.email, photoURL: null,
    joinedAt: Date.now(), teamIds, deactivated: false,
  });
}
const inbox = async (uid: string) => (await db.collection(`users/${uid}/notifications`).where('workspaceId', '==', ws).get()).docs;
// Live emulator triggers queue behind the rest of the suite's writes; allow for that.
async function until(check: () => Promise<boolean>, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return true; await new Promise((r) => setTimeout(r, 250)); }
  return false;
}

beforeAll(async () => {
  const s = crypto.randomUUID().slice(0, 8);
  const mk = async (n: string) => { const u = await auth.createUser({ email: `${n}-${s}@example.test`, emailVerified: true }); return { uid: u.uid, email: u.email!, via: 'web' as const }; };
  owner = await mk('owner'); insider = await mk('insider'); outsiderMember = await mk('outside');
  const created = await createWorkspace(owner, { name: 'Sec review', slug: `sec-${s}`, kind: 'organization' });
  ws = created.workspaceId;
  privateTeam = (await createTeam(owner, { workspaceId: ws, name: 'Private', key: 'PRV', private: true })).teamId;
  await addMember(insider, [created.teamId, privateTeam]);
  await addMember(outsiderMember, [created.teamId]);
});

describe('BR-03 notification recipients', () => {
  it('only active members who can see the issue are notified; removal purges the inbox', async () => {
    const issue = await createIssue(owner, ws, { teamId: privateTeam, title: 'Confidential incident' });
    const strangerUid = `stranger${crypto.randomUUID().slice(0, 8)}`;
    // Untrusted ids written directly (as a client or bad import could): non-viewer member + non-member.
    await db.doc(`workspaces/${ws}/issues/${issue.id}`).update({
      assigneeIds: [insider.uid, outsiderMember.uid, strangerUid], lastActorId: owner.uid, lastVia: 'web', updatedAt: Date.now(),
    });
    expect(await until(async () => (await inbox(insider.uid)).length > 0)).toBe(true);
    await new Promise((r) => setTimeout(r, 1500)); // let any (wrong) fan-out land
    expect(await inbox(outsiderMember.uid)).toHaveLength(0);
    expect((await db.collection(`users/${strangerUid}/notifications`).get()).size).toBe(0);

    await updateMember(owner, { workspaceId: ws, userId: insider.uid, deactivated: true });
    expect(await inbox(insider.uid)).toHaveLength(0);
  }, 30_000);
});

describe('BR-04 drafts', () => {
  it('the API refuses draft issues', async () => {
    await expect(createIssue(owner, ws, { teamId: privateTeam, title: 'x', draft: true })).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('BR-02 document ACL', () => {
  it('derives restricted from the project, binds children, and cascades privacy changes', async () => {
    const project = await createProject(owner, ws, { name: 'Secret project', private: true });
    const doc = await createDocument(owner, ws, { title: 'Plan', projectId: project.id });
    expect((await db.doc(`workspaces/${ws}/documents/${doc.id}`).get()).get('restricted')).toBe(true);
    await expect(createDocument(owner, ws, { title: 'Child', parentId: doc.id })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(getDocument(outsiderMember, ws, doc.id)).rejects.toMatchObject({ code: 'not-found' });

    await updateProject(owner, ws, project.id, { private: false });
    expect((await db.doc(`workspaces/${ws}/documents/${doc.id}`).get()).get('restricted')).toBe(false);
    await updateProject(owner, ws, project.id, { private: true });
    expect((await db.doc(`workspaces/${ws}/documents/${doc.id}`).get()).get('restricted')).toBe(true);
  });
});
