// Two people's apps against the Firestore emulator with the team rules.
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDatabase } from '../../packages/localdb/src/admin.js';
import { Engine } from '../../packages/localdb/src/engine.js';
import * as exported from '../../server/src/index.js';
import { idle, startTriggers } from '../../server/src/platform/events.js';
import { addComment, addRelation, createIssue, updateIssue } from '../../server/src/services/issues.js';
import { firestoreFiles } from '../../server/src/cloud/firestore-files.js';
import { bucket, setTeamFiles } from '../../server/src/platform/storage.js';
import { createAttachmentUpload } from '../../server/src/services/attachments.js';
import { migrate } from '../../server/src/cloud/migrate.js';
import { teamInvites } from '../../server/src/cloud/team-invites.js';
import { createInvite, createTeam, createWorkspace } from '../../server/src/services/workspaces.js';
import { firestoreRest } from '../../server/src/cloud/rest.js';
import { deleteWorkspace } from '../../server/src/services/workspace-delete.js';
import { createTeamSync } from '../../server/src/cloud/team-sync.js';
import { auth } from '../../server/src/platform/auth.js';

// Never the real database (see vitest.config.mjs).
if (process.env.BRAINIAC_DB_FILE !== ':memory:') throw new Error('Run with: npm run test:rules');
const PROJECT = 'demo-brainiac';
let env: RulesTestEnvironment;

const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
/** The emulator accepts unsigned tokens. */
const token = (uid: string) => async () => `${part({ alg: 'none', typ: 'JWT' })}.${part({
  sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, aud: PROJECT,
  iss: `https://securetoken.google.com/${PROJECT}`, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
})}.`;
const app = (uid: string, engine: Engine) => {
  const refused: string[] = [];
  return { engine, refused, sync: createTeamSync(engine, firestoreRest(PROJECT, token(uid)), uid, (m) => refused.push(m)).sync };
};
const set = (path: string, data: object, merge = true) => ({ type: 'set' as const, path, data, merge });

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  await env.clearFirestore();
});
afterAll(() => env.cleanup());

const olivia = { uid: 'olive', email: 'olive@example.test', via: 'web' as const };

describe('two people, each with their own app', () => {
  it('shares a workspace according to their roles', async () => {
    const olive = app('olive', getDatabase().engine);
    await auth.createUser({ uid: 'olive', email: 'olive@example.test', emailVerified: true });
    const { workspaceId: ws, teamId } = await createWorkspace({ uid: 'olive', email: 'olive@example.test', via: 'web' }, { name: 'Acme', slug: 'acme', kind: 'organization', teamName: 'Core', teamKey: 'CORE' });
    await olive.sync();
    // Everything that founds a workspace is accepted (the audit log has no rules yet).
    expect(olive.refused.filter((m) => !m.includes('auditLogs'))).toEqual([]);

    // Olive adds Mia (invitations by email are a later stage).
    const person = (uid: string, role: string) => ({ userId: uid, role, customRoleId: null, displayName: uid, email: `${uid}@example.test`, photoURL: null, joinedAt: 1, teamIds: [teamId], deactivated: false, membershipGeneration: 1 });
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await db.doc(`workspaces/${ws}/members/mia`).set(person('mia', 'member'));
      await db.doc(`users/mia/memberships/${ws}`).set({ workspaceId: ws, role: 'member', name: 'Acme', joinedAt: 1 });
      // As her own app would when accepting, so Olive's app hears of it.
      await db.doc(`workspaces/${ws}/changes/joined`).set({ by: 'mia', paths: [`workspaces/${ws}/members/mia`], at: new Date() });
    });
    await olive.sync();

    const mia = app('mia', new Engine(':memory:'));
    await mia.sync();
    expect(mia.engine.get(`workspaces/${ws}`)?.data.name).toBe('Acme');
    expect(mia.engine.get(`workspaces/${ws}/teams/${teamId}`)).not.toBeNull();

    // Both take the next issue number while apart; the second is renumbered, nothing is lost.
    const issue = (engine: Engine, id: string, by: string) => {
      const team = engine.get(`workspaces/${ws}/teams/${teamId}`)!.data;
      const number = Number(team.issueCounter) + 1;
      const now = Date.now();
      engine.commit([
        set(`workspaces/${ws}/teams/${teamId}`, { issueCounter: number }),
        set(`workspaces/${ws}/issues/${id}`, {
          id, teamId, teamPrivate: false, number, identifier: `CORE-${number}`, title: id, description: '', type: 'task', statusId: 's', statusCategory: 'backlog',
          priority: 0, assigneeIds: [], labelIds: [], subscriberIds: [], searchTokens: [], startDate: null, dueDate: null, estimate: null, customFields: {},
          sortOrder: 'a', draft: false, cycleId: null, creatorId: by, lastActorId: by, lastVia: 'web', archivedAt: null, deletedAt: null, schemaVersion: 1, createdAt: now, updatedAt: now,
        }, false),
      ]);
    };
    issue(olive.engine, 'first', 'olive');
    issue(mia.engine, 'second', 'mia');
    await olive.sync();
    await mia.sync();
    expect(mia.engine.get(`workspaces/${ws}/issues/second`)?.data.identifier).toBe('CORE-2');
    expect(mia.engine.get(`workspaces/${ws}/issues/first`)?.data.identifier).toBe('CORE-1');
    await olive.sync();
    expect(olive.engine.get(`workspaces/${ws}/issues/second`)?.data.title).toBe('second');

    // The app's own services and triggers, unchanged: history, notifications, counters all get through the rules.
    const stop = startTriggers(exported, getDatabase());
    const project = `workspaces/${ws}/projects/p`;
    olive.engine.commit([set(project, { id: 'p', name: 'Launch', private: false, memberIds: [], leadId: null, issueCount: 0, completedIssueCount: 0, createdAt: 1 }, false)]);
    const task = await createIssue(olivia, ws, { teamId, title: 'Ship it', projectId: 'p' });
    const other = await createIssue(olivia, ws, { teamId, title: 'Test it' });
    await idle();
    await updateIssue(olivia, ws, task.id, { assigneeIds: ['mia'] });
    await addComment(olivia, ws, { issueId: task.id, body: 'Please take this one' });
    await addRelation(olivia, ws, { type: 'blocks', fromIssue: task.id, toIssue: other.id });
    await idle();
    stop();
    const before = olive.refused.length;
    await olive.sync();
    expect(olive.refused.slice(before)).toEqual([]);

    await mia.sync();
    expect(mia.engine.get(`workspaces/${ws}/issues/${task.id}`)?.data.assigneeIds).toEqual(['mia']);
    expect(mia.engine.under('users/mia/notifications').map((p) => mia.engine.get(p)!.data.kind)).toContain('assigned');
    expect(mia.engine.under(`workspaces/${ws}/issues/${task.id}`).some((p) => p.includes('/activity/'))).toBe(true);
    expect(mia.engine.under(`workspaces/${ws}/issues/${task.id}`).some((p) => p.includes('/comments/'))).toBe(true);
    expect(mia.engine.under(`workspaces/${ws}/relations`)).toHaveLength(1);
    expect(mia.engine.get(project)?.data.issueCount).toBe(1);

    // A file Olive attaches reaches Mia in pieces, through the same rules.
    const rest = (uid: string) => firestoreRest(PROJECT, token(uid));
    setTeamFiles(firestoreFiles(rest('olive'), 'olive'));
    const restart = startTriggers(exported, getDatabase());
    const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1_600_000, 7)]);
    const upload = await createAttachmentUpload(olivia, { workspaceId: ws, issueId: task.id, name: 'shot.png', size: bytes.length });
    await bucket.file(upload.path).save(bytes, { metadata: upload.metadata });
    await expect.poll(async () => (await getDatabase().doc(`workspaces/${ws}/issues/${task.id}/attachments/${upload.attachment.id}`).get()).get('state'), { timeout: 10_000 }).toBe('ready');
    await idle();
    await expect.poll(() => firestoreFiles(rest('mia'), 'mia').get(upload.path).then((b) => b?.length), { timeout: 20_000 }).toBe(bytes.length);
    restart();
    await olive.sync();
    await mia.sync();
    expect(mia.engine.get(`workspaces/${ws}/issues/${task.id}/attachments/${upload.attachment.id}`)?.data.state).toBe('ready');
    expect((await firestoreFiles(rest('mia'), 'mia').get(upload.path))!.equals(bytes)).toBe(true);
    // Someone outside the workspace gets nothing.
    expect(await firestoreFiles(rest('eve'), 'eve').get(upload.path)).toBeNull();
    setTeamFiles(null);

    // A change the rules refuse is taken back and kept aside.
    mia.engine.commit([set(`workspaces/${ws}`, { name: 'Mine now' })]);
    await mia.sync();
    expect(mia.engine.get(`workspaces/${ws}`)?.data.name).toBe('Acme');
    expect(mia.engine.rejectedCommits().length).toBeGreaterThan(0);

    // Removed: the copy on her PC goes.
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(`workspaces/${ws}/members/mia`).update({ deactivated: true });
    });
    await mia.sync();
    expect(mia.engine.get(`workspaces/${ws}`)).toBeNull();
    expect(mia.engine.get(`workspaces/${ws}/issues/first`)).toBeNull();
  });

  it('lets an invited person find, accept and see the workspace, or decline', async () => {
    const olive = app('olive', getDatabase().engine);
    await olive.sync();
    const ws = olive.engine.under('users/olive/memberships')[0]!.split('/').at(-1)!;
    const invite = async (email: string) => (await createInvite(olivia, { workspaceId: ws, email, role: 'member', projectIds: ['p'] })).inviteId;
    const ids = { workspaceId: ws, inviteId: await invite('noah@example.test') };
    const no = { workspaceId: ws, inviteId: await invite('zoe@example.test') };
    await olive.sync();

    const person = (uid: string) => teamInvites(firestoreRest(PROJECT, token(uid)), { uid, email: `${uid}@example.test`, displayName: uid, photoURL: null });
    expect((await person('noah').list()).map((i) => i.inviteId)).toEqual([ids.inviteId]);
    expect(await person('eve').accept(ids)).toBeNull();
    expect(await person('noah').accept(ids)).toEqual({ workspaceId: ws, alreadyMember: false });
    expect(await person('noah').list()).toEqual([]);
    await person('zoe').decline(no);
    expect(await person('zoe').list()).toEqual([]);

    const noah = app('noah', new Engine(':memory:'));
    await noah.sync();
    expect(noah.engine.get(`workspaces/${ws}`)?.data.name).toBeTruthy();
    await olive.sync();
    expect(olive.engine.get(`workspaces/${ws}/members/noah`)?.data.role).toBe('member');
    // The one who invited sees that it was accepted.
    expect(olive.engine.get(`workspaces/${ws}/invites/${ids.inviteId}`)?.data.acceptedBy).toBe('noah');
    expect(noah.engine.get(`workspaces/${ws}/projects/p`)?.data.memberIds).toContain('noah');
  });

  it('moves a PC’s data to its owner’s account with their own sign-in, without overwriting', async () => {
    const owner = { uid: 'owen', email: 'owen@example.test', displayName: 'Owen' };
    const issue = (n: number) => ({ path: `workspaces/old/issues/i${n}`, data: { id: `i${n}`, title: 'About local-owner', creatorId: 'local-owner', assigneeIds: ['local-owner'], teamId: 't', teamPrivate: false, createdAt: 1 } });
    const docs = [
      { path: 'workspaces/old', data: { id: 'old', name: 'Old work', ownerId: 'local-owner', createdAt: 1 } },
      { path: 'workspaces/old/members/local-owner', data: { userId: 'local-owner', role: 'owner', teamIds: [], deactivated: false, email: 'owner@localhost', extra: true } },
      { path: 'workspaces/old/teams/t', data: { id: 't', name: 'T', key: 'T', private: false, issueCounter: 25 } },
      ...Array.from({ length: 25 }, (_, n) => issue(n)),
      { path: 'workspaces/old/issues/i0/comments/c', data: { id: 'c', issueId: 'i0', authorId: 'brainiac-agent', body: 'done', createdAt: 1 } },
      { path: 'users/local-owner/memberships/old', data: { workspaceId: 'old', role: 'owner', name: 'Old work' } },
      { path: 'users/local-owner/notifications/n', data: { workspaceId: 'old', title: 'Old news', actorId: 'brainiac-agent', createdAt: 1, readAt: 5, archivedAt: null } },
      { path: 'workspaces/old/apiTokens/x', data: { userId: 'local-owner' } },
    ];
    const bytes = Buffer.from('hello');
    const meta = { name: 'workspaces/old/issues/i0/attachments/a/a.txt', generation: '1', size: bytes.length };
    const rest = firestoreRest(PROJECT, token('owen'));
    const input = { rest, owner, docs, files: [{ meta, read: async () => bytes }] };
    expect(await migrate(input)).toEqual({ documents: 31, files: 1, skipped: [] });

    const owen = app('owen', new Engine(':memory:'));
    await owen.sync();
    expect(owen.engine.get('workspaces/old/issues/i24')!.data).toMatchObject({ creatorId: 'owen', assigneeIds: ['owen'], title: 'About local-owner' });
    expect(owen.engine.get('workspaces/old')!.data.importing).toBeUndefined();
    expect((await firestoreFiles(rest, 'owen').get(meta.name))!.equals(bytes)).toBe(true);
    // Run again, or by someone else: nothing is written, and the free writing is over.
    expect((await migrate(input)).skipped).toEqual(['old']);
    expect((await migrate({ ...input, rest: firestoreRest(PROJECT, token('eve')), owner: { ...owner, uid: 'eve' } })).skipped).toEqual(['old']);
    await expect(rest.put('workspaces/old/issues/i1/comments/forged', { authorId: 'someone' })).rejects.toThrow(/403/);
  });

  it('keeps a new workspace and a new project, made the way the app makes them', async () => {
    const olive = app('olive', getDatabase().engine);
    await olive.sync();
    const { workspaceId } = await createWorkspace(olivia, { name: 'Fresh', slug: 'fresh', kind: 'organization', teamName: 'Project 1', teamKey: 'PRJ' });
    await olive.sync();
    const { teamId } = await createTeam(olivia, { workspaceId, name: 'camlab', key: 'CAMLAB', private: false });
    await olive.sync();
    olive.engine.commit([set(`workspaces/${workspaceId}/teams/${teamId}`, { icon: 'data:image/png;base64,AA' })]);
    await olive.sync();
    expect(olive.refused).toEqual([]);
    expect(olive.engine.get(`workspaces/${workspaceId}/teams/${teamId}`)?.data.name).toBe('camlab');
  });

  it('accepts what the agent writes on a member’s PC: its comment, the status move and the notification', async () => {
    const olive = app('olive', getDatabase().engine);
    await olive.sync();
    const { workspaceId, teamId } = await createWorkspace(olivia, { name: 'Agents', slug: 'agents-ws', kind: 'organization', teamName: 'Project', teamKey: 'AGT' });
    await olive.sync();
    const issue = await createIssue(olivia, workspaceId, { teamId, title: 'Let the agent do it', assigneeIds: ['olive'] });
    await olive.sync();
    const statuses = (await getDatabase().collection(`workspaces/${workspaceId}/statuses`).get()).docs;
    const done = statuses.find((s) => s.get('name') === 'Done')!;
    const at = Date.now();
    olive.engine.commit([
      set(`workspaces/${workspaceId}/issues/${issue.id}/comments/c1`, { id: 'c1', issueId: issue.id, authorId: 'brainiac-agent', authorName: 'Brainiac', via: 'agent', body: 'Ready', mentions: [], reactions: {}, createdAt: at, updatedAt: at, editedAt: null, deletedAt: null }, false),
      set(`users/olive/notifications/n1`, { id: 'n1', workspaceId, kind: 'agent_run', issueId: issue.id, issueIdentifier: issue.identifier, title: 'PR ready', actorId: 'brainiac-agent', createdAt: at, readAt: null, archivedAt: null }, false),
      set(`workspaces/${workspaceId}/issues/${issue.id}`, { statusId: done.id, statusCategory: 'completed', completedAt: at, updatedAt: at, lastActorId: 'brainiac-agent', lastVia: 'agent' }),
    ]);
    await olive.sync();
    expect(olive.refused).toEqual([]);
  });

  it('syncs an ongoing task chat between Brainiac PC and Brainiac Mobile', async () => {
    const olive = app('olive', getDatabase().engine);
    await olive.sync();
    const { workspaceId, teamId } = await createWorkspace(olivia, { name: 'Mobile Sync', slug: 'mobile-sync', kind: 'organization', teamName: 'Mobile', teamKey: 'MOB' });
    await olive.sync();
    const at = Date.now();
    // PC starts an agent run and posts an agent question
    olive.engine.commit([
      set(`workspaces/${workspaceId}/agentRuns/r-mob`, {
        id: 'r-mob', issueId: 'i-mob', identifier: 'MOB-1', issueTitle: 'Chat from phone',
        teamId, teamPrivate: false, requestedBy: 'olive', runAsUserId: 'olive', agent: 'claude',
        repoId: 'repo1', repoName: 'app', branch: 'brainiac/mob-1', baseBranch: 'main',
        status: 'running', chat: true, waiting: true, pendingInput: false, messageCount: 1,
        createdAt: at, updatedAt: at,
      }, false),
      set(`workspaces/${workspaceId}/agentRuns/r-mob/messages/m1`, {
        id: 'm1', at, role: 'agent', text: 'QUESTION: Should we use bottom tabs on phone?',
      }, false),
    ]);
    await olive.sync();
    expect(olive.refused).toEqual([]);

    // Phone reads from Firestore as olive and sends a reply + change feed entry
    const phoneRest = firestoreRest(PROJECT, token('olive'));
    expect((await phoneRest.get(`workspaces/${workspaceId}/agentRuns/r-mob/messages/m1`))?.text).toContain('bottom tabs');
    await phoneRest.commit(
      [
        {
          path: `workspaces/${workspaceId}/agentRuns/r-mob/messages/m2`,
          kind: 'create',
          data: { id: 'm2', at: at + 100, role: 'user', text: 'Yes, use 5 bottom tabs and Vaul sheets!', authorId: 'olive', pending: true },
        },
        {
          path: `workspaces/${workspaceId}/agentRuns/r-mob`,
          kind: 'set',
          fields: ['pendingInput', 'waiting', 'messageCount', 'updatedAt'],
          data: { pendingInput: true, waiting: false, messageCount: 2, updatedAt: at + 100 },
        },
      ],
      [{ path: `workspaces/${workspaceId}/changes/mob-reply-1`, data: { by: 'olive', paths: [`workspaces/${workspaceId}/agentRuns/r-mob`, `workspaces/${workspaceId}/agentRuns/r-mob/messages/m2`] } }],
    );

    // Another synced engine (or PC download) sees the mobile reply ready for takeInput
    const secondPc = app('olive', new Engine(':memory:'));
    await secondPc.sync();
    expect(secondPc.engine.get(`workspaces/${workspaceId}/agentRuns/r-mob`)?.data.pendingInput).toBe(true);
    expect(secondPc.engine.get(`workspaces/${workspaceId}/agentRuns/r-mob/messages/m2`)?.data.text).toContain('5 bottom tabs');
  });

  it('deletes a workspace from Firestore too, and only for its owner', async () => {
    const olive = app('olive', getDatabase().engine);
    await olive.sync();
    const { workspaceId } = await createWorkspace(olivia, { name: 'Doomed', slug: 'doomed', kind: 'organization', teamName: 'Core', teamKey: 'DOOM' });
    await olive.sync();
    const rest = firestoreRest(PROJECT, token('olive'));
    expect(await rest.get(`workspaces/${workspaceId}`)).not.toBeNull();
    await deleteWorkspace(olivia, { workspaceId, confirmSlug: 'doomed' });
    await olive.sync();
    expect(olive.refused.filter((m) => !m.includes('auditLogs') && !m.includes('notification'))).toEqual([]);
    expect(await rest.get(`workspaces/${workspaceId}`).catch(() => null)).toBeNull();
    expect(await rest.get(`workspaces/${workspaceId}/members/olive`).catch(() => null)).toBeNull();
    expect(await rest.get(`users/olive/memberships/${workspaceId}`).catch(() => null)).toBeNull();
  });
});
