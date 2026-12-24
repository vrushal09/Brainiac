// A project sent between two people's workspaces through the Firestore emulator, with the team rules. The services
// use this process's one database, so the two take turns on it, as two people signing in on the same PC would.
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDatabase } from '../../packages/localdb/src/admin.js';
import { firestoreFiles } from '../../server/src/cloud/firestore-files.js';
import { firestoreRest } from '../../server/src/cloud/rest.js';
import { createTeamSync } from '../../server/src/cloud/team-sync.js';
import * as exported from '../../server/src/index.js';
import { auth } from '../../server/src/platform/auth.js';
import { idle, startTriggers } from '../../server/src/platform/events.js';
import { bucket, setTeamFiles } from '../../server/src/platform/storage.js';
import { addComment, createIssue } from '../../server/src/services/issues.js';
import { setTransferCloud, transfers } from '../../server/src/services/transfers.js';
import { createWorkspace } from '../../server/src/services/workspaces.js';

if (process.env.BRAINIAC_DB_FILE !== ':memory:') throw new Error('Run with: npm run test:rules');
const PROJECT = 'demo-brainiac';
let env: RulesTestEnvironment;
let refused: string[] = [];
const engine = () => getDatabase().engine;

const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
const token = (uid: string) => async () => `${part({ alg: 'none', typ: 'JWT' })}.${part({
  sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, aud: PROJECT,
  iss: `https://securetoken.google.com/${PROJECT}`, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
})}.`;
const actor = (uid: string) => ({ uid, email: `${uid}@example.test`, via: 'web' as const });

/** What team.ts does at sign-in. */
function signIn(uid: string) {
  if (engine().meta('user') !== uid) {
    engine().reset();
    engine().setMeta('user', uid);
  }
  const rest = firestoreRest(PROJECT, token(uid));
  const sync = createTeamSync(engine(), rest, uid, (m, e) => refused.push(`${m} ${String(e)}`));
  setTeamFiles(firestoreFiles(rest, uid));
  setTransferCloud({
    find: async (slug) => {
      const entry = await rest.get(`directory/${slug}`).catch(() => null);
      return entry ? { workspaceId: entry.workspaceId as string, name: entry.name as string, logoUrl: (entry.logoUrl as string | null) ?? null } : null;
    },
    part: async (id, i) => ((await rest.get(`transfers/${id}/parts/${i}`))?.data as string | undefined) ?? null,
    sync: () => sync.sync(),
  });
  return sync;
}
const found = async (uid: string, slug: string) => {
  await auth.createUser({ uid, email: `${uid}@example.test`, emailVerified: true, displayName: uid }).catch(() => undefined);
  const sync = signIn(uid);
  const made = await createWorkspace(actor(uid), { name: slug, slug, kind: 'organization', teamName: 'Website', teamKey: 'WEB' });
  await idle();
  await sync.sync();
  await sync.sync(); // the second pass lists the workspace under its URL key
  return { ...made, sync };
};
const stored = async <T>(read: (db: ReturnType<ReturnType<RulesTestEnvironment['unauthenticatedContext']>['firestore']>) => Promise<T>) => {
  let out!: T;
  await env.withSecurityRulesDisabled(async (context) => { out = await read(context.firestore()); });
  return out;
};
const unexpected = () => refused.filter((m) => !m.includes('auditLogs'));

let stopTriggers = () => {};
beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  await env.clearFirestore();
  stopTriggers = startTriggers(exported);
});
afterAll(async () => {
  stopTriggers();
  setTransferCloud(null);
  setTeamFiles(null);
  await env.cleanup();
});

describe('a project moving between two people’s workspaces', () => {
  let target: { workspaceId: string };
  let source: { workspaceId: string; teamId: string };
  let transferId: string;
  let issueId: string;

  it('is sent by URL key by someone who is not in the receiving workspace', async () => {
    target = await found('mia', 'mia-space');
    const olive = await found('olive', 'olive-space');
    source = olive;
    expect(unexpected()).toEqual([]);
    const created = await createIssue(actor('olive'), olive.workspaceId, { teamId: olive.teamId, title: 'Ship it' });
    issueId = created.id;
    await addComment(actor('olive'), olive.workspaceId, { issueId, body: 'note' });
    const path = `workspaces/${olive.workspaceId}/issues/${issueId}`;
    await getDatabase().doc(`${path}/attachments/f1`).set({ id: 'f1', issueId, name: 'a.txt', fileName: 'a.txt', size: 5, state: 'ready', contentType: 'text/plain', kind: 'file', uploadedBy: 'olive', createdAt: Date.now() });
    await bucket.file(`${path}/attachments/f1/a.txt`).save(Buffer.from('hello'), { checked: true, metadata: { contentType: 'text/plain', metadata: { brainiacVerifiedType: 'text/plain' } } });
    await idle();
    await olive.sync.sync();
    refused = [];
    ({ transferId } = (await transfers(actor('olive'), { action: 'send', workspaceId: olive.workspaceId, teamId: olive.teamId, slug: 'mia-space' })) as { transferId: string });
    expect(unexpected()).toEqual([]);
    expect((await stored((db) => db.doc(`transfers/${transferId}`).get())).get('status')).toBe('pending');
  });

  it('lets only the two workspaces’ admins see it, and only the receiver answer', async () => {
    const as = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true }).firestore();
    const mine = (uid: string, ws: string) => getDocs(query(collection(as(uid), 'transfers'), where('toWorkspaceId', '==', ws)));
    await assertSucceeds(mine('mia', target.workspaceId));
    await assertFails(mine('eve', target.workspaceId));
    await assertFails(getDoc(doc(as('eve'), `transfers/${transferId}/parts/0`)));
    await assertFails(getDoc(doc(as('mia'), `workspaces/${source.workspaceId}`)));
    await assertFails(updateDoc(doc(as('olive'), `transfers/${transferId}`), { status: 'accepted', decidedAt: 1 }));
    await assertFails(updateDoc(doc(as('mia'), `transfers/${transferId}`), { fromName: 'Someone else' }));
    await assertFails(setDoc(doc(as('olive'), 'transfers/fake'), {
      id: 'fake', fromWorkspaceId: source.workspaceId, fromName: 'A bank', fromLogo: null, toWorkspaceId: target.workspaceId, createdBy: 'olive', status: 'uploading',
    }));
    await assertFails(setDoc(doc(as('eve'), 'directory/mia-space'), { workspaceId: target.workspaceId, name: 'mia-space', logoUrl: null }));
  });

  it('arrives with its tasks, comments and files when accepted', async () => {
    const mia = signIn('mia');
    await mia.sync();
    refused = [];
    const { teamId } = (await transfers(actor('mia'), { action: 'accept', workspaceId: target.workspaceId, transferId })) as { teamId: string };
    await idle();
    await mia.sync();
    expect(unexpected()).toEqual([]);
    expect(engine().rejectedCommits().flatMap((r) => r.ops.map((o) => o.path)).filter((p) => !p.includes('auditLogs'))).toEqual([]);
    const base = `workspaces/${target.workspaceId}`;
    expect((await stored((db) => db.doc(`${base}/teams/${teamId}`).get())).data()).toMatchObject({ name: 'Website', receiving: false, issueCounter: 1 });
    expect((await stored((db) => db.doc(`${base}/issues/${issueId}`).get())).data()).toMatchObject({ title: 'Ship it', teamId, creatorId: 'mia' });
    for (const [child, count] of [['comments', 1], ['attachments', 1], ['files', 1]] as const) {
      expect((await stored((db) => db.collection(`${base}/issues/${issueId}/${child}`).get())).size, child).toBe(count);
    }
  });

  it('is archived for the sender afterwards', async () => {
    const olive = signIn('olive');
    await olive.sync();
    refused = [];
    await transfers(actor('olive'), { action: 'list', workspaceId: source.workspaceId });
    await olive.sync();
    expect(unexpected()).toEqual([]);
    expect((await stored((db) => db.doc(`workspaces/${source.workspaceId}/teams/${source.teamId}`).get())).get('archivedAt')).toBeGreaterThan(0);
    expect((await stored((db) => db.doc(`transfers/${transferId}`).get())).get('settledAt')).toBeGreaterThan(0);
  });
});
