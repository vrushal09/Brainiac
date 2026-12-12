/**
 * Two-way sync engine against the local database with an in-memory remote tracker. Runs in its own
 * project namespace (no live triggers), so each step calls the engine the way the triggers would.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FieldValues, Integration } from '@yg/domain';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { seal } from '../../src/integrations/crypto.js';
import { linkContext, loadIntegration, pullLink, pullRemoteIssueById, syncIssue } from '../../src/integrations/engine.js';
import { projectContext, pullProjects, syncProject } from '../../src/integrations/projects.js';
import { registerProviderForTests } from '../../src/integrations/providers/index.js';
import { ProviderError, type Provider, type RemoteComment, type RemoteIssue } from '../../src/integrations/providers/types.js';
import { integrationAction } from '../../src/integrations/service.js';
import { syncStateRef } from '../../src/integrations/store.js';
import { createIssue, updateIssue } from '../../src/services/issues.js';
import { createWorkspace } from '../../src/services/workspaces.js';

// ---------------------------------------------------------------- in-memory remote tracker

interface Item { id: string; number: number; fields: FieldValues; createdAt: number; updatedAt: number; creatorId: string | null; comments: RemoteComment[]; deleted?: boolean }

class FakeRemote {
  items = new Map<string, Item>();
  seq = 0;
  clock = Date.now();
  calls: string[] = [];
  failNext: ProviderError | null = null;
  teams = [{ id: 'team-eng', key: 'ENG', name: 'Engineering' }];
  projects = new Map<string, { id: string; fields: FieldValues; updatedAt: number; archived: boolean }>();
  addProject(fields: FieldValues) {
    const p = { id: randomUUID(), updatedAt: this.tick(), archived: false, fields: { name: 'Remote project', description: '', projectState: 'planned', lead: null, startDate: null, targetDate: null, teams: ['team-eng'], ...fields } };
    this.projects.set(p.id, p);
    return p;
  }
  viewProject(p: { id: string; fields: FieldValues; updatedAt: number; archived: boolean }) {
    return { id: p.id, url: `https://remote.test/project/${p.id}`, fields: structuredClone(p.fields), updatedAt: p.updatedAt, archived: p.archived };
  }
  tick() { return (this.clock += 1000); }
  add(fields: FieldValues, comments: Partial<RemoteComment>[] = []) {
    const t = this.tick();
    const item: Item = {
      id: randomUUID(), number: ++this.seq, createdAt: t, updatedAt: t, creatorId: 'ru-ada',
      fields: { title: 'Remote', description: '', status: 'st-todo', priority: 0, assignees: [], labels: [], dueDate: null, estimate: null, parent: null, archived: false, project: null, ...fields },
      comments: comments.map((c, i) => ({ id: randomUUID(), body: '', authorId: 'ru-bob', authorName: 'Bob Remote', createdAt: t + i, updatedAt: t + i, ...c })),
    };
    this.items.set(item.id, item);
    return item;
  }
  edit(id: string, fields: FieldValues) {
    const it = this.items.get(id)!;
    Object.assign(it.fields, fields);
    it.updatedAt = this.tick();
  }
  view(it: Item): RemoteIssue {
    return {
      id: it.id, identifier: `ENG-${it.number}`, url: `https://remote.test/ENG-${it.number}`, fields: structuredClone(it.fields),
      creatorId: it.creatorId, createdAt: it.createdAt, updatedAt: it.updatedAt, ygIssueId: null,
      comments: it.comments.map((c) => ({ ...c })), commentsComplete: true,
    };
  }
}

function fakeProvider(remote: FakeRemote): Provider {
  const guard = (name: string) => {
    remote.calls.push(name);
    if (remote.failNext) { const e = remote.failNext; remote.failNext = null; throw e; }
  };
  const live = (id: string) => {
    const it = remote.items.get(id);
    return it && !it.deleted ? it : null;
  };
  return {
    kind: 'linear', fields: ['title', 'description', 'status', 'priority', 'assignees', 'labels', 'dueDate', 'estimate', 'parent', 'archived', 'project'],
    webhookScope: 'link',
    nativeAttribution: false, toMarkdown: (s) => s, fromMarkdown: (s) => s, newRemoteId: () => randomUUID(),
    whoami: async () => ({ id: 'ru-owner', name: 'Owner', email: null, orgName: 'Acme' }),
    listTeams: async () => remote.teams.map((t) => ({ ...t })),
    async createTeam(name, key) {
      guard('createTeam');
      const t = { id: `team-${randomUUID().slice(0, 8)}`, key, name };
      remote.teams.push(t);
      return { ...t };
    },
    projects: {
      async listProjects(since) {
        guard('listProjects');
        return { projects: [...remote.projects.values()].filter((p) => p.updatedAt >= since).map((p) => remote.viewProject(p)), next: null };
      },
      async getProject(id) { guard('getProject'); const p = remote.projects.get(id); return p ? remote.viewProject(p) : null; },
      async createProject(fields, preId) {
        guard('createProject');
        const p = { id: preId, updatedAt: remote.tick(), archived: false, fields: { name: '', description: '', projectState: 'planned', lead: null, startDate: null, targetDate: null, teams: [], ...fields } };
        remote.projects.set(p.id, p);
        return remote.viewProject(p);
      },
      async updateProject(id, fields) {
        guard(`updateProject:${Object.keys(fields).sort().join(',')}`);
        const p = remote.projects.get(id);
        if (!p) throw new ProviderError('gone', 404);
        Object.assign(p.fields, fields);
        p.updatedAt = remote.tick();
        return remote.viewProject(p);
      },
    },
    teamMeta: async () => ({
      states: [
        { id: 'st-todo', name: 'Todo', category: 'unstarted', color: '#aaaaaa', position: 1 },
        { id: 'st-doing', name: 'In Progress', category: 'started', color: '#bbbbbb', position: 2 },
        { id: 'st-done', name: 'Done', category: 'completed', color: '#cccccc', position: 3 },
      ],
      labels: [{ id: 'lb-bug', name: 'Bug', color: '#ff0000' }],
    }),
    listUsers: async () => [{ id: 'ru-ada', name: 'Ada', email: null }, { id: 'ru-bob', name: 'Bob Remote', email: bobEmail }, { id: 'ru-owner', name: 'Owner', email: null }],
    async listIssues(_l, since) {
      guard('listIssues');
      return { issues: [...remote.items.values()].filter((i) => !i.deleted && i.updatedAt >= since).map((i) => remote.view(i)), next: null };
    },
    async getIssue(_l, id) { guard('getIssue'); const it = live(id); return it ? remote.view(it) : null; },
    async createIssue(_l, fields, _localId, preId) {
      guard('createIssue');
      const it = remote.add(fields);
      remote.items.delete(it.id);
      it.id = preId ?? it.id;
      remote.items.set(it.id, it);
      return remote.view(it);
    },
    async updateIssue(_l, id, fields) {
      guard(`updateIssue:${Object.keys(fields).sort().join(',')}`);
      const it = live(id);
      if (!it) throw new ProviderError('gone', 404);
      remote.edit(id, fields);
      return remote.view(it);
    },
    async listComments(_l, id) { guard('listComments'); return { comments: live(id)!.comments.map((c) => ({ ...c })), complete: true }; },
    async createComment(_l, issueId, body, _localId, preId) {
      guard('createComment');
      const t = remote.tick();
      const c = { id: preId ?? randomUUID(), body, authorId: 'ru-owner', authorName: 'Owner', createdAt: t, updatedAt: t };
      live(issueId)!.comments.push(c);
      return { ...c };
    },
    async updateComment(_l, issueId, id, body) {
      guard('updateComment');
      const c = live(issueId)!.comments.find((x) => x.id === id)!;
      Object.assign(c, { body, updatedAt: remote.tick() });
      return { ...c };
    },
    async deleteComment(_l, issueId, id) {
      guard('deleteComment');
      const it = live(issueId)!;
      it.comments = it.comments.filter((c) => c.id !== id);
    },
    createWebhook: async () => null,
    deleteWebhook: async () => undefined,
  };
}

// ---------------------------------------------------------------- setup

const remote = new FakeRemote();
let bobEmail = '';
registerProviderForTests('fake', () => fakeProvider(remote));

let owner: Actor;
let member: Actor;
let bob: Actor;
let ws: string;
let integrationId: string;
let linkId: string;
let teamId: string;

const issueDoc = async (id: string) => (await db.doc(`workspaces/${ws}/issues/${id}`).get()).data()!;
const localFor = async (remoteId: string) => (await db.collection(`workspaces/${ws}/issues`).where('external.id', '==', remoteId).limit(1).get()).docs[0]!;
const ctx = async () => linkContext(ws, (await loadIntegration(ws, integrationId))!, linkId)!;
const comments = async (issueId: string) => (await db.collection(`workspaces/${ws}/issues/${issueId}/comments`).orderBy('createdAt').get()).docs.map((d) => d.data());

beforeAll(async () => {
  const s = randomUUID().slice(0, 8);
  const mk = async (n: string, email = `${n}-${s}@example.test`) => {
    const u = await auth.createUser({ email, emailVerified: true, displayName: n });
    return { uid: u.uid, email: u.email!, via: 'web' as const };
  };
  owner = await mk('int-owner');
  member = await mk('int-member');
  bob = await mk('bob', `bob-${s}@remote.test`);
  bobEmail = bob.email!;
  ws = (await createWorkspace(owner, { name: 'Integrations', slug: `int-${s}`, kind: 'organization' })).workspaceId;
  for (const [a, role] of [[member, 'member'], [bob, 'member']] as const) {
    await db.doc(`workspaces/${ws}/members/${a.uid}`).set({
      userId: a.uid, role, customRoleId: null, displayName: a === bob ? 'Bob' : 'Member', email: a.email, photoURL: null, joinedAt: Date.now(), teamIds: [], deactivated: false,
    });
  }
  remote.items.clear();
  const ref = db.collection(`workspaces/${ws}/integrations`).doc();
  integrationId = ref.id;
  const t = Date.now();
  const integration: Integration = {
    id: ref.id, provider: 'fake' as never, name: 'Acme', account: { id: 'ru-owner', name: 'Owner', email: owner.email }, workspaceSlug: null, baseUrl: null,
    status: 'active', lastError: null, links: {}, createdBy: owner.uid, createdAt: t, updatedAt: t,
  };
  await ref.set(integration);
  await db.doc(`_server/integrationSecrets/items/${ref.id}`).set({ workspaceId: ws, apiKey: seal('fake-key', `${ws}/${ref.id}`), webhooks: {} });
});

describe('integrations', () => {
  it('only admins manage integrations, and only in their workspace', async () => {
    await expect(integrationAction(member, { action: 'listRemoteTeams', workspaceId: ws, integrationId })).rejects.toMatchObject({ code: 'permission-denied' });
    const other = await createWorkspace(member, { name: 'Other', slug: `other-${randomUUID().slice(0, 8)}`, kind: 'organization' });
    await expect(integrationAction(member, { action: 'listRemoteTeams', workspaceId: other.workspaceId, integrationId })).rejects.toMatchObject({ code: 'not-found' });
    await expect(integrationAction(owner, { action: 'connect', workspaceId: ws, provider: 'plane', apiKey: 'k'.repeat(10), workspaceSlug: 'x', baseUrl: 'https://10.0.0.1' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('links a remote team: mirrors states and labels, imports issues and comments', async () => {
    remote.add({ title: 'Imported bug', description: 'From **remote**', status: 'st-doing', priority: 1, labels: ['lb-bug'], assignees: ['ru-bob'] },
      [{ body: 'First remote comment', authorId: 'ru-ada', authorName: 'Ada Remote' }, { body: 'Bob here', authorId: 'ru-bob' }]);
    remote.add({ title: 'Archived long ago', archived: true });
    const res = await integrationAction(owner, { action: 'link', workspaceId: ws, integrationId, remoteId: 'team-eng', teamKey: 'LENG', teamName: 'Linear · Engineering' }) as { teamId: string; linkId: string; importing: boolean };
    ({ teamId, linkId } = res);
    expect(res.importing).toBe(false);
    const team = (await db.doc(`workspaces/${ws}/teams/${teamId}`).get()).data()!;
    expect(team).toMatchObject({ key: 'LENG', integration: { provider: 'fake', integrationId, linkId } });
    const statuses = await db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', teamId).get();
    expect(statuses.docs.map((d) => d.get('name')).sort()).toEqual(['Done', 'In Progress', 'Todo']);

    const issues = await db.collection(`workspaces/${ws}/issues`).where('teamId', '==', teamId).get();
    expect(issues.size).toBe(1); // archived remote history isn't imported
    const imported = issues.docs[0]!.data();
    expect(imported).toMatchObject({
      title: 'Imported bug', description: 'From **remote**', identifier: 'LENG-1', priority: 1, statusCategory: 'started',
      statusId: `${linkId}_st-doing`, labelIds: [`${linkId}_lb-bug`], assigneeIds: [bob.uid], lastVia: 'integration',
      external: { provider: 'fake', integrationId, linkId, identifier: 'ENG-1' },
    });
    const cs = await comments(issues.docs[0]!.id);
    expect(cs.map((c) => [c.body, c.authorId, c.authorName ?? null])).toEqual([
      ['First remote comment', 'fake', 'Ada Remote'],
      ['Bob here', bob.uid, null],
    ]);
    const stored = (await db.doc(`workspaces/${ws}/integrations/${integrationId}`).get()).data() as Integration;
    expect(stored.links[linkId]).toMatchObject({ importing: false, lastError: null, teamId });
  });

  it('pushes vBot edits, never echoes them back, and keeps remote-only assignees', async () => {
    const item = [...remote.items.values()].find((i) => i.fields.title === 'Imported bug')!;
    item.fields.assignees = ['ru-bob', 'ru-ada']; // Ada has no vBot account
    item.updatedAt = remote.tick();
    await pullLink(await ctx(), Date.now() + 20_000);
    const local = await localFor(item.id);
    expect(local.get('assigneeIds')).toEqual([bob.uid]);

    await updateIssue(owner, ws, local.id, { title: 'Fixed title', statusId: `${linkId}_st-done`, assigneeIds: [] });
    remote.calls = [];
    await syncIssue(ws, local.id, { push: true });
    expect(remote.calls).toEqual(['updateIssue:assignees,status,title']);
    expect(item.fields).toMatchObject({ title: 'Fixed title', status: 'st-done', assignees: ['ru-ada'] });

    // The provider's echo (and a re-poll) change nothing locally.
    const before = (await issueDoc(local.id)).updatedAt;
    remote.calls = [];
    await pullLink(await ctx(), Date.now() + 20_000);
    expect(remote.calls.filter((c) => c.startsWith('updateIssue'))).toEqual([]);
    expect((await issueDoc(local.id)).updatedAt).toBe(before);
  });

  it('pulls remote edits field by field without touching YG-only changes', async () => {
    const item = [...remote.items.values()].find((i) => i.fields.title === 'Fixed title')!;
    const local = await localFor(item.id);
    await updateIssue(owner, ws, local.id, { dueDate: '2027-01-15' }); // local edit not pushed yet
    remote.edit(item.id, { priority: 4, description: 'Rewritten remotely' });
    await pullLink(await ctx(), Date.now() + 20_000);
    const after = await issueDoc(local.id);
    expect(after).toMatchObject({ priority: 4, description: 'Rewritten remotely', dueDate: '2027-01-15', title: 'Fixed title' });
    expect(item.fields.dueDate).toBe('2027-01-15'); // the pending local change went out in the same pass
  });

  it('creates remote issues for issues made in vBot, without duplicates from concurrent polls', async () => {
    const issue = await createIssue(owner, ws, { teamId, title: 'Made in vBot', description: 'Local body', priority: 2, labelIds: [`${linkId}_lb-bug`] });
    await syncIssue(ws, issue.id, { push: true });
    const ext = (await issueDoc(issue.id)).external;
    const item = remote.items.get(ext.id)!;
    expect(item.fields).toMatchObject({ title: 'Made in vBot', description: 'Local body', priority: 2, labels: ['lb-bug'], status: 'st-todo' });
    expect(ext).toMatchObject({ identifier: `ENG-${item.number}`, linkId });
    await pullLink(await ctx(), Date.now() + 20_000);
    const same = await db.collection(`workspaces/${ws}/issues`).where('teamId', '==', teamId).where('title', '==', 'Made in vBot').get();
    expect(same.size).toBe(1);
  });

  it('syncs comments both ways: create, edit, delete', async () => {
    const issue = (await db.collection(`workspaces/${ws}/issues`).where('title', '==', 'Made in vBot').get()).docs[0]!;
    const item = remote.items.get(issue.get('external').id)!;
    const ref = issue.ref.collection('comments').doc();
    const t = Date.now();
    await ref.set({ id: ref.id, issueId: issue.id, authorId: member.uid, via: 'web', body: 'Hi @[Bob](' + bob.uid + ')', mentions: [bob.uid], reactions: {}, createdAt: t, updatedAt: t, editedAt: null, deletedAt: null });
    await syncIssue(ws, issue.id, { comments: true });
    expect(item.comments.map((c) => c.body)).toEqual(['**Member** (via vBot):\n\nHi @Bob']);
    expect((await ref.get()).get('external')).toMatchObject({ id: item.comments[0]!.id });

    await ref.update({ body: 'Edited locally', editedAt: Date.now() });
    await syncIssue(ws, issue.id, { comments: true });
    expect(item.comments[0]!.body).toBe('**Member** (via vBot):\n\nEdited locally');

    item.comments.push({ id: randomUUID(), body: 'Reply from remote', authorId: 'ru-ada', authorName: 'Ada Remote', createdAt: remote.tick(), updatedAt: remote.clock });
    await pullRemoteIssueById(await ctx(), item.id); // what a webhook delivery does
    expect((await comments(issue.id)).map((c) => c.body)).toContain('Reply from remote');

    item.comments = item.comments.filter((c) => c.body !== 'Reply from remote'); // deleted remotely
    await pullRemoteIssueById(await ctx(), item.id);
    const deleted = (await comments(issue.id)).find((c) => c.body === 'Reply from remote')!;
    expect(deleted.deletedAt).toEqual(expect.any(Number));

    await ref.update({ deletedAt: Date.now() }); // deleted in vBot
    await syncIssue(ws, issue.id, { comments: true });
    expect(item.comments).toEqual([]);
  });

  it('resolves true conflicts by recency and archives issues deleted remotely', async () => {
    const issue = (await db.collection(`workspaces/${ws}/issues`).where('title', '==', 'Made in vBot').get()).docs[0]!;
    const item = remote.items.get(issue.get('external').id)!;
    remote.clock = Date.now() + 60_000; // the remote edit is newer
    remote.edit(item.id, { title: 'Remote wins' });
    await updateIssue(owner, ws, issue.id, { title: 'Local loses' });
    await syncIssue(ws, issue.id, { pull: true, push: true });
    expect((await issueDoc(issue.id)).title).toBe('Remote wins');
    expect(item.fields.title).toBe('Remote wins');

    item.deleted = true;
    await syncIssue(ws, issue.id, { pull: true });
    expect((await issueDoc(issue.id)).archivedAt).toEqual(expect.any(Number));
  });

  it('keeps failed work pending for retry instead of losing it', async () => {
    const issue = await createIssue(owner, ws, { teamId, title: 'Will retry' });
    remote.failNext = new ProviderError('Linear rate limit reached', 429, 1);
    await syncIssue(ws, issue.id, { push: true });
    const state = (await syncStateRef(ws, issue.id).get()).data()!;
    expect(state).toMatchObject({ pending: true, needs: { push: true }, lastError: 'Linear rate limit reached', lockId: null });
    await new Promise((r) => setTimeout(r, 5));
    await syncIssue(ws, issue.id, state.needs);
    expect((await issueDoc(issue.id)).external?.identifier).toMatch(/^ENG-/);
    expect((await syncStateRef(ws, issue.id).get()).data()).toMatchObject({ pending: false, linked: true, lastError: null });
  });

  it('a rejected key pauses the integration with a visible reason', async () => {
    remote.failNext = new ProviderError('Linear rejected the API key', 401);
    await expect(pullLink(await ctx(), Date.now() + 5_000)).rejects.toBeInstanceOf(ProviderError);
    const { reportError } = await import('../../src/integrations/engine.js');
    await reportError(await ctx(), new ProviderError('Linear rejected the API key', 401));
    const stored = (await db.doc(`workspaces/${ws}/integrations/${integrationId}`).get()).data()!;
    expect(stored).toMatchObject({ status: 'error', lastError: 'Linear rejected the API key' });
    await db.doc(`workspaces/${ws}/integrations/${integrationId}`).update({ status: 'active', lastError: null });
  });

  it('links people who use another email: past and future assignments and comments follow them', async () => {
    // Ada uses a different email in the remote tool, so nothing matches her by email.
    const item = remote.add({ title: 'Ada work', assignees: ['ru-ada'] }, [{ body: 'Ada was here', authorId: 'ru-ada', authorName: 'Ada Remote' }]);
    await pullRemoteIssueById(await ctx(), item.id);
    const local = await localFor(item.id);
    expect(local.get('assigneeIds')).toEqual([]);
    expect((await comments(local.id)).at(-1)).toMatchObject({ authorName: 'Ada Remote', external: { authorRemoteId: 'ru-ada' } });

    await expect(integrationAction(member, { action: 'setPerson', workspaceId: ws, integrationId, remoteUserId: 'ru-ada', uid: member.uid }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    const r = await integrationAction(owner, { action: 'setPerson', workspaceId: ws, integrationId, remoteUserId: 'ru-ada', uid: member.uid }) as { updatedIssues: number; updatedComments: number };
    expect(r.updatedIssues).toBeGreaterThanOrEqual(1);
    expect(r.updatedComments).toBeGreaterThanOrEqual(1);
    expect((await issueDoc(local.id)).assigneeIds).toEqual([member.uid]);
    expect((await comments(local.id)).at(-1)).toMatchObject({ authorId: member.uid, authorName: null });

    // Re-attribution is local only (no echo), and assigning in vBot now assigns Ada's remote account.
    remote.calls = [];
    await syncIssue(ws, local.id, { push: true });
    expect(remote.calls.filter((c) => c === 'updateIssue')).toEqual([]);
    const other = await createIssue(owner, ws, { teamId, title: 'For member' });
    await syncIssue(ws, other.id, { push: true });
    await updateIssue(owner, ws, other.id, { assigneeIds: [member.uid] });
    await syncIssue(ws, other.id, { push: true });
    const pushed = [...remote.items.values()].find((x) => x.fields.title === 'For member')!;
    expect(pushed.fields.assignees).toEqual(['ru-ada']);

    const people = await integrationAction(owner, { action: 'listPeople', workspaceId: ws, integrationId }) as { remoteUserId: string; uid: string | null; match: string | null }[];
    expect(people.find((p) => p.remoteUserId === 'ru-ada')).toMatchObject({ uid: member.uid, match: 'admin' });
    expect(people.find((p) => p.remoteUserId === 'ru-bob')).toMatchObject({ uid: bob.uid, match: 'email' });

    // Members see it under Linked accounts and can remove it; an admin can also block a wrong email match.
    const mine = await integrationAction(member, { action: 'myAccounts', workspaceId: ws }) as { integrationId: string; accounts: { remoteUserId: string; match: string }[] }[];
    expect(mine.find((m) => m.integrationId === integrationId)!.accounts).toEqual([expect.objectContaining({ remoteUserId: 'ru-ada', match: 'admin' })]);
    await expect(integrationAction(bob, { action: 'unlinkMe', workspaceId: ws, integrationId, remoteUserId: 'ru-ada' })).rejects.toMatchObject({ code: 'not-found' });
    await integrationAction(member, { action: 'unlinkMe', workspaceId: ws, integrationId, remoteUserId: 'ru-ada' });
    await integrationAction(owner, { action: 'setPerson', workspaceId: ws, integrationId, remoteUserId: 'ru-bob', uid: null });
    const after = await integrationAction(owner, { action: 'listPeople', workspaceId: ws, integrationId }) as { remoteUserId: string; uid: string | null }[];
    expect(after.filter((p) => p.uid !== null)).toEqual([]);
    await integrationAction(owner, { action: 'setPerson', workspaceId: ws, integrationId, remoteUserId: 'ru-bob', uid: bob.uid });
  });

  it('syncs Linear projects both ways and keeps issues in their project', async () => {
    const pctx = async () => (await projectContext(ws, (await loadIntegration(ws, integrationId))!))!;
    // Remote project in a linked team → imported with its lead, state and team.
    const rp = remote.addProject({ name: 'Q3 launch', projectState: 'started', lead: 'ru-bob', targetDate: '2026-09-30' });
    remote.addProject({ name: 'Elsewhere', teams: ['team-unlinked'] });
    await pullProjects(await pctx(), Date.now() + 10_000);
    const projects = await db.collection(`workspaces/${ws}/projects`).where('external.integrationId', '==', integrationId).get();
    expect(projects.docs.map((d) => d.get('name'))).toEqual(['Q3 launch']);
    const local = projects.docs[0]!;
    expect(local.data()).toMatchObject({ state: 'active', leadId: bob.uid, teamIds: [teamId], targetDate: '2026-09-30', private: false, external: { id: rp.id } });

    // Issues follow their project, including one in a project vBot hasn't imported yet.
    const inP = remote.add({ title: 'In project', project: rp.id });
    await pullRemoteIssueById(await ctx(), inP.id);
    expect((await localFor(inP.id)).get('projectId')).toBe(local.id);
    const later = remote.addProject({ name: 'Brand new' });
    const inLater = remote.add({ title: 'In new project', project: later.id });
    await pullRemoteIssueById(await ctx(), inLater.id);
    const laterLocal = (await db.collection(`workspaces/${ws}/projects`).where('external.id', '==', later.id).get()).docs[0]!;
    expect((await localFor(inLater.id)).get('projectId')).toBe(laterLocal.id);

    // vBot edits push only what changed, and never echo.
    await local.ref.update({ name: 'Q3 launch (beta)', state: 'paused', updatedAt: Date.now() });
    remote.calls = [];
    await syncProject(await pctx(), local.id);
    expect(remote.calls).toEqual(['getProject', 'updateProject:name,projectState']);
    expect(rp.fields).toMatchObject({ name: 'Q3 launch (beta)', projectState: 'paused' });
    remote.calls = [];
    await syncProject(await pctx(), local.id);
    expect(remote.calls).toEqual(['getProject']);

    // Remote edits come back without bouncing.
    rp.fields.targetDate = '2026-10-15';
    rp.updatedAt = remote.tick();
    remote.calls = [];
    await pullProjects(await pctx(), Date.now() + 10_000);
    expect((await local.ref.get()).get('targetDate')).toBe('2026-10-15');
    expect(remote.calls.filter((c) => c.startsWith('updateProject'))).toEqual([]);

    // A project made in vBot is created in Linear on request (members can do it), then issues moved in follow.
    const mine = db.collection(`workspaces/${ws}/projects`).doc();
    const t = Date.now();
    await mine.set({ id: mine.id, name: 'Made in vBot', key: null, description: 'Plan', icon: null, color: '#6366F1', state: 'planned', health: 'none', leadId: member.uid, memberIds: [member.uid], teamIds: [], startDate: null, targetDate: null, private: false, issueCount: 0, completedIssueCount: 0, createdAt: t, updatedAt: t, archivedAt: null });
    await expect(integrationAction(member, { action: 'pushProject', workspaceId: ws, projectId: mine.id, integrationId, teamId: 'nope' })).rejects.toMatchObject({ code: 'not-found' });
    const { external } = await integrationAction(member, { action: 'pushProject', workspaceId: ws, projectId: mine.id, integrationId, teamId }) as { external: { id: string; url: string } };
    expect(remote.projects.get(external.id)!.fields).toMatchObject({ name: 'Made in vBot', description: 'Plan', teams: ['team-eng'], lead: null });
    expect((await mine.get()).data()).toMatchObject({ teamIds: [teamId], external: { id: external.id, url: expect.stringContaining(external.id) } });
    await expect(integrationAction(member, { action: 'pushProject', workspaceId: ws, projectId: mine.id, integrationId, teamId })).rejects.toMatchObject({ code: 'already-exists' });
    const moved = await localFor(inP.id);
    await updateIssue(owner, ws, moved.id, { projectId: mine.id });
    await syncIssue(ws, moved.id, { push: true });
    expect(remote.items.get(inP.id)!.fields.project).toBe(external.id);
  });

  it('creates remote teams and links every remote team in one go', async () => {
    await expect(integrationAction(member, { action: 'createRemoteTeam', workspaceId: ws, integrationId, name: 'Ops', teamKey: 'OPS' })).rejects.toMatchObject({ code: 'permission-denied' });
    const r = await integrationAction(owner, { action: 'createRemoteTeam', workspaceId: ws, integrationId, name: 'Ops', teamKey: 'OPS' }) as { teamId: string };
    expect((await db.doc(`workspaces/${ws}/teams/${r.teamId}`).get()).data()).toMatchObject({ key: 'OPS', name: 'Ops', integration: { integrationId } });
    remote.teams.push({ id: 'team-design', key: 'DES', name: 'Design' }, { id: 'team-web', key: 'ENG', name: 'Web' });
    const all = await integrationAction(owner, { action: 'linkAll', workspaceId: ws, integrationId }) as { linked: { remote: string; teamId?: string }[]; remaining: number };
    expect(all.linked.map((l) => l.remote).sort()).toEqual(['Design', 'Web']);
    expect(all.remaining).toBe(0);
    const keys = (await db.collection(`workspaces/${ws}/teams`).get()).docs.map((d) => d.get('key') as string);
    expect(new Set(keys).size).toBe(keys.length); // the second "ENG" got a distinct key
    const again = await integrationAction(owner, { action: 'linkAll', workspaceId: ws, integrationId }) as { linked: unknown[] };
    expect(again.linked).toEqual([]);
  });

  it('a personal link brings in only the issues assigned to its owner', async () => {
    remote.teams.push({ id: 'team-mine', key: 'MINE', name: 'Mine' });
    const mine = remote.add({ title: 'Assigned to the owner', assignees: ['ru-owner'] });
    const bobs = remote.add({ title: 'Assigned to Bob', assignees: ['ru-bob'] });
    const none = remote.add({ title: 'Unassigned' });
    const r = await integrationAction(owner, { action: 'link', workspaceId: ws, integrationId, remoteId: 'team-mine', teamKey: 'MINE', teamName: 'Mine', scope: 'mine' }) as { teamId: string; linkId: string };
    const stored = (await db.doc(`workspaces/${ws}/integrations/${integrationId}`).get()).data() as Integration;
    expect(stored.links[r.linkId]).toMatchObject({ scope: 'mine', ownerUid: owner.uid, lastError: null });
    const byRemote = async (id: string) => (await db.collection(`workspaces/${ws}/issues`).where('external.id', '==', id).limit(1).get()).size;
    expect([await byRemote(mine.id), await byRemote(bobs.id), await byRemote(none.id)]).toEqual([1, 0, 0]);
    // Assigned to the owner later: it arrives on the next change.
    remote.edit(bobs.id, { assignees: ['ru-bob', 'ru-owner'] });
    const loaded = (await loadIntegration(ws, integrationId))!;
    await pullRemoteIssueById(linkContext(ws, loaded, r.linkId)!, bobs.id);
    expect(await byRemote(bobs.id)).toBe(1);
    expect(await byRemote(none.id)).toBe(0);
    // A member without a known remote account gets a clear reason instead of an empty team.
    const orphan = { ...stored.links[r.linkId]!, ownerUid: member.uid };
    const c = linkContext(ws, { ...loaded, integration: { ...loaded.integration, links: { ...loaded.integration.links, [r.linkId]: orphan } } }, r.linkId)!;
    await pullLink(c, Date.now() + 5_000);
    const after = (await db.doc(`workspaces/${ws}/integrations/${integrationId}`).get()).data() as Integration;
    expect(after.links[r.linkId]!.lastError).toMatch(/doesn't know your/);
    await integrationAction(owner, { action: 'unlink', workspaceId: ws, integrationId, linkId: r.linkId });
  });

  it('unlinking stops sync and leaves the vBot team and issues in place', async () => {
    await integrationAction(owner, { action: 'unlink', workspaceId: ws, integrationId, linkId });
    const team = (await db.doc(`workspaces/${ws}/teams/${teamId}`).get()).data()!;
    expect(team.integration).toBeUndefined();
    const issue = (await db.collection(`workspaces/${ws}/issues`).where('teamId', '==', teamId).limit(1).get()).docs[0]!;
    remote.calls = [];
    await updateIssue(owner, ws, issue.id, { title: 'Local only now' });
    await syncIssue(ws, issue.id, { push: true });
    expect(remote.calls).toEqual([]);
    const audit = await db.collection(`workspaces/${ws}/auditLogs`).where('action', 'in', ['integration.linked', 'integration.unlinked']).get();
    expect(audit.docs.filter((d) => d.get('action') === 'integration.unlinked' && d.get('metadata.linkId') === linkId).length).toBe(1);
  });
});
