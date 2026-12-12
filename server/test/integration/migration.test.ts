/**
 * "Import everything" against the emulators with an in-memory provider: archived history, comments,
 * relations, links, copied files (attachments + images embedded in Markdown), milestones, project updates,
 * modules and documents. Runs in the isolated integrations project (no live triggers): slices are driven here.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import type { FieldValues, Integration } from '@yg/domain';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { seal } from '../../src/integrations/crypto.js';
import { migrations, runMigrationSlice } from '../../src/integrations/migration.js';
import { registerProviderForTests } from '../../src/integrations/providers/index.js';
import { ProviderError, UnsupportedError, type Provider, type RemoteIssue, type RemoteProject } from '../../src/integrations/providers/types.js';
import { integrationAction } from '../../src/integrations/service.js';
import { attachmentBucket } from '../../src/services/attachments.js';
import { createWorkspace } from '../../src/services/workspaces.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const t0 = Date.now() - 100_000;
const issue = (id: string, n: number, fields: FieldValues, comments: { id: string; body: string }[] = []): RemoteIssue => ({
  id, identifier: `ENG-${n}`, url: `https://remote.test/ENG-${n}`, creatorId: null, createdAt: t0, updatedAt: t0 + n, ygIssueId: null,
  fields: { title: id, description: '', status: 'st-todo', priority: 0, assignees: [], labels: [], dueDate: null, estimate: null, parent: null, archived: false, project: 'rp-1', ...fields },
  comments: comments.map((c) => ({ ...c, authorId: 'ru-ada', authorName: 'Ada', createdAt: t0, updatedAt: t0 })), commentsComplete: true,
});
const remoteIssues = [
  issue('ri-1', 1, { description: 'Screenshot: ![shot](https://files.remote.test/a.png)' }, [{ id: 'rc-1', body: 'see https://files.remote.test/b.png' }, { id: 'rc-2', body: 'second' }]),
  issue('ri-2', 2, { archived: true, title: 'Old archived' }, [{ id: 'rc-3', body: 'history' }]),
  issue('ri-3', 3, {}),
];
const project: RemoteProject = { id: 'rp-1', url: null, updatedAt: t0, archived: false, fields: { name: 'Launch', description: '', projectState: 'started', lead: null, startDate: null, targetDate: null, teams: ['team-eng'] } };
let downloads = 0;
let failDownloadOnce = true;

function fake(): Provider {
  return {
    kind: 'linear', fields: ['title', 'description', 'status', 'priority', 'assignees', 'labels', 'dueDate', 'estimate', 'parent', 'archived', 'project'],
    webhookScope: 'link', nativeAttribution: false, toMarkdown: (s) => s, fromMarkdown: (s) => s, newRemoteId: () => randomUUID(),
    whoami: async () => ({ id: 'ru-owner', name: 'Owner', email: null, orgName: 'Acme' }),
    listTeams: async () => [{ id: 'team-eng', key: 'ENG', name: 'Engineering' }],
    createTeam: async () => { throw new Error('no'); },
    teamMeta: async () => ({ states: [{ id: 'st-todo', name: 'Todo', category: 'unstarted', color: '#aaaaaa', position: 1 }], labels: [] }),
    listUsers: async () => [{ id: 'ru-ada', name: 'Ada', email: null }],
    // Like the real providers' regular polls, a link only imports live issues; archived ones arrive via the full import.
    listIssues: async () => ({ issues: remoteIssues.map((i) => structuredClone(i)), next: null }),
    getIssue: async (_l, id) => structuredClone(remoteIssues.find((i) => i.id === id) ?? null),
    createIssue: async () => { throw new Error('no'); },
    updateIssue: async (_l, id) => structuredClone(remoteIssues.find((i) => i.id === id)!),
    listComments: async (_l, id) => ({ comments: structuredClone(remoteIssues.find((i) => i.id === id)!.comments!), complete: true }),
    createComment: async () => { throw new Error('no'); },
    updateComment: async () => { throw new Error('no'); },
    deleteComment: async () => undefined,
    createWebhook: async () => null,
    deleteWebhook: async () => undefined,
    projects: {
      listProjects: async () => ({ projects: [structuredClone(project)], next: null }),
      getProject: async () => structuredClone(project),
      createProject: async () => { throw new Error('no'); },
      updateProject: async () => structuredClone(project),
    },
    migration: {
      documentScope: 'integration',
      async listIssueExtras(_l, page) {
        if (!page) return { items: [{ remoteIssueId: 'ri-1', links: [{ url: 'https://github.com/acme/app/pull/1', title: 'PR #1' }], files: [{ url: 'https://files.remote.test/spec.png', name: 'spec.png' }], relations: [{ type: 'blocks', from: 'ri-1', to: 'ri-3' }, { type: 'relates', from: 'ri-3', to: 'ri-1' }] }], next: 'p2' };
        return { items: [{ remoteIssueId: 'ri-3', links: [], files: [], relations: [{ type: 'relates', from: 'ri-1', to: 'ri-3' }, { type: 'blocks', from: 'ri-3', to: 'ri-unlinked' }] }], next: null };
      },
      projectHistory: async () => ({
        milestones: [{ id: 'ms-1', name: 'Beta', targetDate: '2026-12-01', position: 1, issueIds: ['ri-3'] }],
        updates: [{ id: 'up-1', body: 'On track', health: 'on_track', authorId: 'ru-ada', authorName: 'Ada', createdAt: t0 }],
      }),
      listDocuments: async () => [{ id: 'doc-1', title: 'Runbook', content: '# Steps', remoteProjectId: 'rp-1', authorId: null, createdAt: t0, updatedAt: t0, archived: false }],
      isFileUrl: (u) => u.startsWith('https://files.remote.test/'),
      async download(url) {
        if (url.endsWith('b.png') && failDownloadOnce) { failDownloadOnce = false; throw new ProviderError('Linear refused the file download', 403); }
        downloads++;
        return { bytes: PNG, name: url.split('/').at(-1)! };
      },
    },
  };
}

registerProviderForTests('fakemig', () => fake());

let owner: Actor;
let ws: string;
let integrationId: string;
let teamId: string;

beforeAll(async () => {
  const s = randomUUID().slice(0, 8);
  const u = await auth.createUser({ email: `mig-${s}@example.test`, emailVerified: true, displayName: 'Owner' });
  owner = { uid: u.uid, email: u.email!, via: 'web' };
  ws = (await createWorkspace(owner, { name: 'Migration', slug: `mig-${s}`, kind: 'organization' })).workspaceId;
  const ref = db.collection(`workspaces/${ws}/integrations`).doc();
  integrationId = ref.id;
  const integration: Integration = {
    id: ref.id, provider: 'fakemig' as never, name: 'Acme', account: { id: 'ru-owner', name: 'Owner', email: null }, workspaceSlug: null, baseUrl: null,
    status: 'active', lastError: null, links: {}, createdBy: owner.uid, createdAt: Date.now(), updatedAt: Date.now(),
  };
  await ref.set(integration);
  await db.doc(`_server/integrationSecrets/items/${ref.id}`).set({ workspaceId: ws, apiKey: seal('fake-key', `${ws}/${ref.id}`), webhooks: {} });
  ({ teamId } = await integrationAction(owner, { action: 'link', workspaceId: ws, integrationId, remoteId: 'team-eng', teamKey: 'LENG', teamName: 'Eng' }) as { teamId: string });
});

const byRemote = async (rid: string) => (await db.collection(`workspaces/${ws}/issues`).where('external.id', '==', rid).limit(1).get()).docs[0];
async function runToEnd() {
  for (let i = 0; i < 20; i++) {
    const job = (await migrations.doc(integrationId).get()).data()!;
    if (job.state !== 'running') return;
    await runMigrationSlice(integrationId, 60_000);
  }
  throw new Error('migration did not finish');
}

it('needs integrations.manage and a linked team', async () => {
  const other = await auth.createUser({ email: `m2-${randomUUID().slice(0, 8)}@example.test`, emailVerified: true });
  await db.doc(`workspaces/${ws}/members/${other.uid}`).set({ userId: other.uid, role: 'member', teamIds: [], deactivated: false, customRoleId: null });
  await expect(integrationAction({ uid: other.uid, email: null, via: 'web' }, { action: 'migrate', workspaceId: ws, integrationId })).rejects.toMatchObject({ code: 'permission-denied' });
});

it('imports everything: archived history, comments, relations, links, files, milestones, updates and documents', async () => {
  expect(await byRemote('ri-2')).toBeUndefined(); // the regular link skipped archived history
  const status = await integrationAction(owner, { action: 'migrate', workspaceId: ws, integrationId }) as { state: string };
  expect(status.state).toBe('running');
  await runToEnd();

  const m = (await db.doc(`workspaces/${ws}/integrations/${integrationId}`).get()).get('migration');
  expect(m).toMatchObject({ state: 'done', phase: 'done', lastError: null });
  expect(m.counts).toMatchObject({ issues: 3, relations: 2, links: 1, milestones: 1, updates: 1, documents: 1 });
  expect(m.counts.files).toBe(2); // spec.png (attachment) + a.png (description); b.png failed once and is reported
  expect(m.skipped.map((x: { what: string }) => x.what)).toEqual(expect.arrayContaining(['Relation blocks', 'LENG-1: https://files.remote.test/b.png']));

  const archived = (await byRemote('ri-2'))!;
  expect(archived.get('archivedAt')).toBeTypeOf('number');
  expect((await archived.ref.collection('comments').get()).docs.map((c) => c.get('body'))).toEqual(['history']);
  const one = (await byRemote('ri-1'))!;
  expect((await one.ref.collection('comments').get()).size).toBe(2);

  const three = (await byRemote('ri-3'))!;
  const rels = (await db.collection(`workspaces/${ws}/relations`).where('fromTeamId', '==', teamId).get()).docs.map((d) => d.data());
  expect(rels.map((r) => r.type).sort()).toEqual(['blocks', 'relates']); // the relates pair seen from both sides is stored once
  expect(rels.find((r) => r.type === 'blocks')).toMatchObject({ fromIssueId: one.id, toIssueId: three.id });

  expect((await one.ref.collection('links').get()).docs.map((d) => d.get('title'))).toEqual(['PR #1']);
  const files = (await one.ref.collection('attachments').get()).docs.map((d) => d.data());
  expect(files.map((f) => f.sourceUrl).sort()).toEqual(['https://files.remote.test/a.png', 'https://files.remote.test/spec.png']);
  expect(files.every((f) => f.state === 'pending' && f.uploadedBy === owner.uid && f.importedBy === owner.uid)).toBe(true);
  const [exists] = await attachmentBucket().file(`workspaces/${ws}/issues/${one.id}/attachments/${files[0]!.id}/${files[0]!.fileName}`).exists();
  expect(exists).toBe(true);

  const project = (await db.collection(`workspaces/${ws}/projects`).where('external.integrationId', '==', integrationId).get()).docs[0]!;
  expect((await project.ref.collection('milestones').get()).docs.map((d) => d.get('name'))).toEqual(['Beta']);
  expect(three.get('milestoneId') ?? (await three.ref.get()).get('milestoneId')).toBeTruthy();
  expect((await project.ref.collection('updates').get()).docs[0]!.data()).toMatchObject({ body: 'On track', health: 'on_track', authorName: 'Ada' });
  const docs = (await db.collection(`workspaces/${ws}/documents`).where('importedFrom.id', '==', 'doc-1').get()).docs;
  expect(docs.map((d) => [d.get('title'), d.get('content'), d.get('projectId')])).toEqual([['Runbook', '# Steps', project.id]]);

  // Running again is idempotent and picks up what failed before.
  const before = downloads;
  await integrationAction(owner, { action: 'migrate', workspaceId: ws, integrationId });
  await runToEnd();
  expect(downloads - before).toBe(1); // only b.png, the one that failed
  expect((await db.collection(`workspaces/${ws}/relations`).where('fromTeamId', '==', teamId).get()).size).toBe(2);
  expect((await db.collection(`workspaces/${ws}/issues`).where('teamId', '==', teamId).get()).size).toBe(3);
});

it('reports features a provider does not offer instead of failing', async () => {
  const p = fake();
  p.migration!.listIssueExtras = async () => { throw new UnsupportedError("This Plane instance's API doesn't provide relations"); };
  registerProviderForTests('fakemig', () => p);
  await integrationAction(owner, { action: 'migrate', workspaceId: ws, integrationId });
  await runToEnd();
  const m = (await db.doc(`workspaces/${ws}/integrations/${integrationId}`).get()).get('migration');
  expect(m.state).toBe('done');
  expect(m.skipped).toEqual(expect.arrayContaining([{ what: 'extras', reason: "This Plane instance's API doesn't provide relations" }]));
  registerProviderForTests('fakemig', () => fake());
});
