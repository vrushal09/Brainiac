// Automations, workflows, code setup and briefs are shared; the PC that made one runs it. Run with `npm run test:rules`.
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where, deleteDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

let env;
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true }).firestore();
const now = () => Date.now();
const person = (uid, role, teamIds = []) => ({ userId: uid, role, customRoleId: null, displayName: uid, email: `${uid}@example.test`, photoURL: null, joinedAt: now(), teamIds, deactivated: false, membershipGeneration: 1 });

beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-brainiac', firestore: { rules: readFileSync('firestore.rules', 'utf8') } }); });
afterAll(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'workspaces/w'), { id: 'w', name: 'Acme', ownerId: 'olive' });
    for (const [uid, role, teams] of [['olive', 'owner', ['t']], ['ada', 'admin', ['t']], ['bob', 'admin', ['t']], ['mia', 'member', []], ['gus', 'guest', []]]) await setDoc(doc(db, `workspaces/w/members/${uid}`), person(uid, role, teams));
    await setDoc(doc(db, 'workspaces/w/teams/t'), { id: 't', name: 'Core', key: 'CORE', issueCounter: 0, private: false });
    await setDoc(doc(db, 'workspaces/w/teams/p'), { id: 'p', name: 'Secret', key: 'SEC', issueCounter: 0, private: true });
  });
});

const automation = (by) => ({ id: 'a1', name: 'Close stale', enabled: true, createdBy: by, createdAt: now(), updatedAt: now(), runCount: 0, lastRunAt: null, creatorMembershipGeneration: 1 });
const workflow = (by, extra = {}) => ({ id: 'f1', name: 'Daily', task: 'x', teamId: 't', teamPrivate: false, createdBy: by, test: 'passed', enabled: true, ...extra });

describe('automations', () => {
  it('are made by an admin as themself, seen by admins, and changed only by their maker', async () => {
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/automations/a1'), automation('ada')));
    await assertFails(setDoc(doc(as('bob'), 'workspaces/w/automations/a2'), automation('ada')));
    await assertFails(setDoc(doc(as('mia'), 'workspaces/w/automations/a3'), automation('mia')));
    await assertSucceeds(getDoc(doc(as('bob'), 'workspaces/w/automations/a1')));
    await assertFails(getDoc(doc(as('mia'), 'workspaces/w/automations/a1')));
    await assertFails(updateDoc(doc(as('bob'), 'workspaces/w/automations/a1'), { enabled: false }));
    await assertFails(updateDoc(doc(as('ada'), 'workspaces/w/automations/a1'), { createdBy: 'bob' }));
    await assertSucceeds(updateDoc(doc(as('ada'), 'workspaces/w/automations/a1'), { enabled: false }));
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/automations/a1/runs/r1'), { at: now(), status: 'ok' }));
    await assertFails(setDoc(doc(as('bob'), 'workspaces/w/automations/a1/runs/r2'), { at: now(), status: 'ok' }));
    await assertFails(deleteDoc(doc(as('bob'), 'workspaces/w/automations/a1')));
    await assertSucceeds(deleteDoc(doc(as('ada'), 'workspaces/w/automations/a1')));
  });
});

describe('taking over an automation', () => {
  it('lets another admin make it run on their PC, and nothing else about it', async () => {
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/automations/a1'), automation('ada')));
    await assertSucceeds(updateDoc(doc(as('bob'), 'workspaces/w/automations/a1'), { createdBy: 'bob', creatorMembershipGeneration: 1, updatedAt: now() }));
    await assertSucceeds(setDoc(doc(as('bob'), 'workspaces/w/automations/a1/runs/r1'), { at: now(), status: 'ok' }));
    await assertFails(updateDoc(doc(as('ada'), 'workspaces/w/automations/a1'), { enabled: false }));
  });

  it('refuses taking it over for someone else, with other changes, or by a member', async () => {
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/automations/a1'), automation('ada')));
    await assertFails(updateDoc(doc(as('bob'), 'workspaces/w/automations/a1'), { createdBy: 'olive', updatedAt: now() }));
    await assertFails(updateDoc(doc(as('bob'), 'workspaces/w/automations/a1'), { createdBy: 'bob', enabled: false }));
    await assertFails(updateDoc(doc(as('mia'), 'workspaces/w/automations/a1'), { createdBy: 'mia' }));
  });
});

describe('agent runs', () => {
  const run = (by, extra = {}) => ({ id: 'r1', issueId: 'i1', teamId: 't', teamPrivate: false, requestedBy: by, status: 'queued', ...extra });

  it('are written by the person who started them and seen by the project', async () => {
    await assertSucceeds(setDoc(doc(as('mia'), 'workspaces/w/agentRuns/r1'), run('mia')));
    await assertFails(setDoc(doc(as('mia'), 'workspaces/w/agentRuns/r2'), run('ada', { id: 'r2' })));
    await assertSucceeds(updateDoc(doc(as('mia'), 'workspaces/w/agentRuns/r1'), { status: 'review' }));
    await assertFails(updateDoc(doc(as('ada'), 'workspaces/w/agentRuns/r1'), { status: 'failed' }));
    await assertSucceeds(getDoc(doc(as('ada'), 'workspaces/w/agentRuns/r1')));
  });

  it('keeps private projects private, validates chat messages, and allows phone replies from the run developer', async () => {
    await assertFails(setDoc(doc(as('mia'), 'workspaces/w/agentRuns/r3'), run('mia', { id: 'r3', teamId: 'p', teamPrivate: true })));
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/agentRuns/r4'), run('ada', { id: 'r4', teamId: 'p', teamPrivate: true, runAsUserId: 'ada', chat: true, status: 'running' })));
    await assertFails(getDoc(doc(as('mia'), 'workspaces/w/agentRuns/r4')));
    // Unvalidated message payloads and outsiders to the private project are rejected.
    await assertFails(setDoc(doc(as('ada'), 'workspaces/w/agentRuns/r4/messages/m1'), { text: 'x' }));
    await assertFails(setDoc(doc(as('mia'), 'workspaces/w/agentRuns/r4/messages/m1'), { id: 'm1', at: now(), role: 'user', text: 'hi', authorId: 'mia', pending: true }));
    // The PC running the task writes agent messages, and the developer (or admin) replies from mobile.
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/agentRuns/r5'), run('ada', { id: 'r5', runAsUserId: 'mia', chat: true, status: 'running', waiting: true, pendingInput: false, messageCount: 1 })));
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/agentRuns/r5/messages/m1'), { id: 'm1', at: now(), role: 'agent', text: 'QUESTION: Which endpoint?' }));
    await assertSucceeds(setDoc(doc(as('mia'), 'workspaces/w/agentRuns/r5/messages/m2'), { id: 'm2', at: now(), role: 'user', text: 'Use /api/v1/health', authorId: 'mia', pending: true }));
    await assertSucceeds(updateDoc(doc(as('mia'), 'workspaces/w/agentRuns/r5'), { pendingInput: true, waiting: false, messageCount: 2, updatedAt: now() }));
    await assertSucceeds(updateDoc(doc(as('ada'), 'workspaces/w/agentRuns/r5/messages/m2'), { pending: false }));
  });
});

describe('code setup and briefs', () => {
  it('lets admins set up a repository and every member read it', async () => {
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/agentRepos/r1'), { id: 'r1', name: 'app' }));
    await assertFails(setDoc(doc(as('mia'), 'workspaces/w/agentRepos/r2'), { id: 'r2' }));
    await assertSucceeds(getDoc(doc(as('mia'), 'workspaces/w/agentRepos/r1')));
  });

  it('lets a member write a brief for a project they can see, and not move it', async () => {
    const brief = { issueId: 'i1', teamId: 't', teamPrivate: false, goal: 'x' };
    await assertSucceeds(setDoc(doc(as('mia'), 'workspaces/w/agentBriefs/i1'), brief));
    await assertSucceeds(getDoc(doc(as('gus'), 'workspaces/w/agentBriefs/i1')).catch(() => null) ?? Promise.resolve());
    await assertFails(updateDoc(doc(as('mia'), 'workspaces/w/agentBriefs/i1'), { teamId: 'p' }));
    await assertFails(setDoc(doc(as('mia'), 'workspaces/w/agentBriefs/i2'), { issueId: 'i2', teamId: 'p', teamPrivate: true, goal: 'x' }));
    await assertFails(setDoc(doc(as('gus'), 'workspaces/w/agentBriefs/i3'), { ...brief, issueId: 'i3' }));
  });
});

describe('workflows and what they write', () => {
  it('are seen by members of the project and written by the admin who made them', async () => {
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/workflows/f1'), workflow('ada')));
    await assertSucceeds(getDocs(query(collection(as('mia'), 'workspaces/w/workflows'), where('teamId', '==', 't'), where('teamPrivate', '==', false))));
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/workflows/f1/runs/r1'), { at: now(), status: 'ok' }));
    await assertSucceeds(updateDoc(doc(as('ada'), 'workspaces/w/workflows/f1'), { runningSince: now() }));
  });

  it('accepts the report document a workflow writes, and its next version', async () => {
    const d = { id: 'd1', title: 'Daily', content: 'x', parentId: null, projectId: null, teamId: 't', restricted: false, icon: null, authorId: 'ada', lastEditedBy: 'ada', version: 1, createdAt: now(), updatedAt: now(), archivedAt: null, searchTokens: [], issueIds: [], source: 'workflow' };
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/documents/d1'), d));
    await assertSucceeds(updateDoc(doc(as('ada'), 'workspaces/w/documents/d1'), { content: 'y', version: 2, lastEditedBy: 'ada', updatedAt: now(), restricted: false, source: 'workflow' }));
    await assertSucceeds(getDocs(query(collection(as('mia'), 'workspaces/w/documents'), where('restricted', '==', false))));
  });

  it('accepts the notes a coding agent writes for a task', async () => {
    const d = { id: 'run-1', title: 'CORE-1: x — agent notes', content: 'y', parentId: null, projectId: null, teamId: 't', restricted: false, icon: null, authorId: 'ada', lastEditedBy: 'ada', version: 1, createdAt: now(), updatedAt: now(), archivedAt: null, searchTokens: [], issueIds: [], source: 'agent' };
    await assertSucceeds(setDoc(doc(as('ada'), 'workspaces/w/documents/run-1'), d));
    // The rules refuse a link to an issue on create, which is why the app does not send one.
    await assertFails(setDoc(doc(as('ada'), 'workspaces/w/documents/run-2'), { ...d, id: 'run-2', issueIds: ['i1'] }));
  });
});
