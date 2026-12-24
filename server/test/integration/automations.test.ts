import { randomUUID } from 'node:crypto';
import {
  AUTOMATION_ACTOR_ID, MAX_AUTOMATION_RUNS_PER_HOUR, MAX_WORKSPACE_AUTOMATIONS, type Automation, type AutomationAction, type AutomationTrigger,
} from '@brainiac/domain';
import { LocalDatabase, type DocumentReference, type DocumentSnapshot } from '@brainiac/localdb/admin';
import type { Request, Response } from '../../src/platform/https.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { apiHandler } from '../../src/api/index.js';
import { buildOpenApi } from '../../src/api/openapi.js';
import { runDueSoonAutomations } from '../../src/automations/due-soon.js';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { automationCollection, createAutomation, updateAutomation } from '../../src/services/automations.js';
import { createIssue, updateIssue } from '../../src/services/issues.js';
import { createApiToken, createTeam, createWorkspace } from '../../src/services/workspaces.js';
import { onCommentCreated, onIssueWritten } from '../../src/triggers/issues.js';
import { webhookDeliveries } from '../../src/webhooks/store.js';

let owner: Actor;
let member: Actor;

beforeAll(async () => {
  const suffix = randomUUID();
  const [ownerAccount, memberAccount] = await Promise.all([
    auth.createUser({ email: `automation-owner-${suffix}@example.test` }),
    auth.createUser({ email: `automation-member-${suffix}@example.test` }),
  ]);
  owner = { uid: ownerAccount.uid, email: ownerAccount.email!, via: 'web' };
  member = { uid: memberAccount.uid, email: memberAccount.email!, via: 'web' };
});

async function workspace() {
  const { workspaceId: ws, teamId } = await createWorkspace(owner, {
    name: 'Automation tests', slug: `auto-${randomUUID().slice(0, 12)}`, kind: 'organization',
  });
  const root = db.doc(`workspaces/${ws}`);
  await root.collection('members').doc(member.uid).create({ userId: member.uid, role: 'member', deactivated: false, teamIds: [] });
  const statuses = await root.collection('statuses').where('teamId', '==', teamId).limit(25).get();
  const status = (category: string) => statuses.docs.find((doc) => doc.get('category') === category)!.id;
  return { ws, teamId, root, status };
}

async function issue(ws: string, teamId: string, dueDate?: string) {
  const data = await createIssue(owner, ws, { teamId, title: 'Automation target', dueDate });
  return db.doc(`workspaces/${ws}/issues/${data.id}`);
}

function configure(ws: string, trigger: AutomationTrigger, actions: AutomationAction[], creator = owner, teamIds?: string[]) {
  return createAutomation(creator, ws, { name: 'Test automation', trigger, actions, teamIds });
}

function sourceEvent() {
  return { id: randomUUID(), time: new Date().toISOString(), specversion: '1.0' as const, source: 'emulator-test' };
}

// The shared Functions emulator can also process these writes. Both paths derive the
// same automation run identifier from the LocalDatabase commit and converge transactionally.
async function issueWrite(ws: string, ref: DocumentReference, before: DocumentSnapshot, after: DocumentSnapshot) {
  const event = { ...sourceEvent(), params: { ws, issueId: ref.id }, data: { before, after } };
  await onIssueWritten.run(event as Parameters<typeof onIssueWritten.run>[0]);
}

async function edit(ws: string, ref: DocumentReference, patch: unknown) {
  const before = await ref.get();
  await updateIssue(owner, ws, ref.id, patch);
  const after = await ref.get();
  await issueWrite(ws, ref, before, after);
  return { before, after };
}

function configRef(ws: string, id: string) {
  return automationCollection(ws).doc(id);
}

function runs(ws: string, id: string) {
  return configRef(ws, id).collection('runs').limit(10).get();
}

async function call<T>(ws: string, suffix: string, token: string, method = 'GET', body?: unknown) {
  const url = `/api/v1/workspaces/${ws}/automations${suffix}`;
  const req = {
    method, url, path: url.split('?')[0], body, socket: { remoteAddress: '127.0.0.1' },
    get: (header: string) => header.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined,
  } as unknown as Request;
  let status = 200;
  let result: unknown;
  const res = {
    set: () => res, vary: () => res,
    status(code: number) { status = code; return res; },
    json(data: unknown) { result = data; return res; },
  } as unknown as Response;
  await apiHandler(req, res);
  return { status, body: result as { data: T } };
}

describe('workspace automations', { timeout: 20_000 }, () => {
  it('adds a label and named system comment on a status change, records activity, and deduplicates retries', async () => {
    const { ws, teamId, root, status } = await workspace();
    const label = root.collection('labels').doc();
    await label.create({ name: 'Started', teamId });
    const ref = await issue(ws, teamId);
    const rule = await configure(ws, { type: 'issue.status_changed', to: { statusCategory: 'started' } }, [
      { type: 'add_label', labelId: label.id }, { type: 'add_comment', body: '**Work started**' },
    ]);
    const { before, after } = await edit(ws, ref, { statusId: status('started') });
    await issueWrite(ws, ref, before, after);
    const result = await ref.get();
    expect(result.get('labelIds')).toEqual([label.id]);
    expect(result.get('lastVia')).toBe('automation');
    const comments = await ref.collection('comments').limit(3).get();
    expect(comments.size).toBe(1);
    expect(comments.docs[0]!.data()).toMatchObject({
      body: '**Work started**', authorId: AUTOMATION_ACTOR_ID, authorName: 'Brainiac Automation', via: 'automation',
    });
    await issueWrite(ws, ref, after, result);
    const activity = await ref.collection('activity').limit(20).get();
    expect(activity.docs.map((doc) => doc.data())).toContainEqual(expect.objectContaining({
      via: 'automation', actorId: AUTOMATION_ACTOR_ID, actorName: rule.name, field: 'labelIds',
      automationRunId: result.get('lastAutomation.runId'),
    }));
    const runLog = await runs(ws, rule.id);
    expect(runLog.size).toBe(1);
    expect(runLog.docs[0]!.get('actions')).toEqual(rule.actions);
    expect(runLog.docs[0]!.get('automationRunExpireAt').toMillis() - runLog.docs[0]!.get('at')).toBe(30 * 86_400_000);
  });

  it('preserves issue and comment activity and notifications when automation execution fails', async () => {
    const { ws, teamId, status } = await workspace();
    await configure(ws, { type: 'issue.status_changed' }, [{ type: 'add_comment', body: 'Status rule' }]);
    await configure(ws, { type: 'comment.created' }, [{ type: 'set_priority', priority: 1 }]);
    const ref = await issue(ws, teamId);
    await ref.update({ subscriberIds: [member.uid] });
    const after = await ref.get();
    const before = Object.create(after) as DocumentSnapshot;
    before.data = () => ({ ...after.data(), statusId: status('started'), statusCategory: 'started' });
    const commentId = randomUUID();
    const commentEvent = {
      ...sourceEvent(), params: { ws, issueId: ref.id, commentId },
      data: {
        createTime: after.updateTime!,
        data: () => ({ id: commentId, issueId: ref.id, via: 'web', authorId: owner.uid, body: 'Test comment', mentions: [] }),
      },
    } as unknown as Parameters<typeof onCommentCreated.run>[0];
    // `db` is a proxy that picks the database per request, so the method is replaced on the class.
    const transactions = vi.spyOn(LocalDatabase.prototype, 'runTransaction').mockRejectedValueOnce(new Error('issue automation transaction failed'))
      .mockRejectedValueOnce(new Error('comment automation transaction failed'));
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await issueWrite(ws, ref, before, after);
      await onCommentCreated.run(commentEvent);
      expect(logs).toHaveBeenCalledWith('Issue automation execution failed', ws, ref.id, expect.any(String), 'Error');
      expect(logs).toHaveBeenCalledWith('Comment automation execution failed', ws, ref.id, expect.any(String), 'Error');
    } finally {
      transactions.mockRestore();
      logs.mockRestore();
    }
    const activity = await ref.collection('activity').limit(20).get();
    const records = activity.docs.map((doc) => doc.data());
    expect(records).toContainEqual(expect.objectContaining({ field: 'statusId', to: after.get('statusId') }));
    expect(records).toContainEqual(expect.objectContaining({ kind: 'commented', to: commentId }));
    const notifications = await db.collection(`users/${member.uid}/notifications`).where('issueId', '==', ref.id).limit(10).get();
    expect(notifications.docs.map((doc) => doc.get('kind'))).toEqual(expect.arrayContaining(['status_changed', 'commented']));
  });

  it('notifies only active members who can see the assigned issue’s private team', async () => {
    const { ws, root } = await workspace();
    const privateTeam = await createTeam(owner, { workspaceId: ws, name: 'Private', key: 'SEC', private: true });
    const visible = `vis-${randomUUID()}`;
    const inactive = `inactive-${randomUUID()}`;
    await Promise.all([
      root.collection('members').doc(visible).create({ role: 'viewer', teamIds: [privateTeam.teamId], deactivated: false }),
      root.collection('members').doc(inactive).create({ role: 'admin', teamIds: [], deactivated: true }),
    ]);
    const ref = await issue(ws, privateTeam.teamId);
    const rule = await configure(ws, { type: 'issue.assigned' }, [
      { type: 'notify_users', userIds: [visible, member.uid, inactive, 'outsider'] },
    ]);
    await edit(ws, ref, { assigneeIds: [owner.uid] });
    for (const [uid, count] of [[visible, 1], [member.uid, 0], [inactive, 0], ['outsider', 0]] as const) {
      const notifications = await db.collection(`users/${uid}/notifications`).where('issueId', '==', ref.id).limit(10).get();
      expect(notifications.docs.filter((doc) => doc.get('kind') === 'automation')).toHaveLength(count);
    }
    expect((await runs(ws, rule.id)).docs[0]!.get('actions')).toEqual([{ type: 'notify_users', userIds: [visible] }]);
  });

  it('records creator demotion and enforces private visibility for custom-role creators', async () => {
    const { ws, teamId, root } = await workspace();
    const membership = root.collection('members').doc(member.uid);
    await membership.update({ role: 'admin' });
    const rule = await configure(ws, { type: 'issue.priority_changed' }, [{ type: 'add_comment', body: 'Blocked' }], member);
    const ref = await issue(ws, teamId);
    await membership.update({ role: 'member' });
    await edit(ws, ref, { priority: 2 });
    expect((await ref.collection('comments').limit(1).get()).empty).toBe(true);
    const error = (await configRef(ws, rule.id).get()).get('lastError');
    expect(error).toMatch(/creator lacks current permission/);
    expect((await runs(ws, rule.id)).docs[0]!.get('error')).toBe(error);

    await root.collection('customRoles').doc('automation-runner').create({
      name: 'Automation runner', baseRole: 'member', grant: ['automations.manage'], revoke: [],
    });
    await membership.update({ customRoleId: 'automation-runner' });
    const secret = await createTeam(owner, { workspaceId: ws, name: 'Secret', key: 'SEC', private: true });
    const privateIssue = await issue(ws, secret.teamId);
    await edit(ws, privateIssue, { priority: 1 });
    expect((await privateIssue.collection('comments').limit(1).get()).empty).toBe(true);
    expect((await configRef(ws, rule.id).get()).get('lastError')).toMatch(/team access/);
    await edit(ws, ref, { priority: 3 });
    expect((await ref.collection('comments').limit(1).get()).size).toBe(1);
    expect((await configRef(ws, rule.id).get()).get('lastError')).toBeUndefined();
  });

  it('chains status → priority → status without running the first automation again', async () => {
    const { ws, teamId, status } = await workspace();
    const ref = await issue(ws, teamId);
    const a = await configure(ws, { type: 'issue.status_changed' }, [{ type: 'set_priority', priority: 1 }]);
    const b = await configure(ws, { type: 'issue.priority_changed' }, [{ type: 'set_status', statusId: status('completed') }]);
    const { after: firstStatus } = await edit(ws, ref, { statusId: status('started') });
    const afterA = await ref.get();
    // If the live trigger has already completed B, its run is already available.
    if (afterA.get('statusCategory') !== 'completed') await issueWrite(ws, ref, firstStatus, afterA);
    const afterB = await vi.waitFor(async () => {
      const snap = await ref.get();
      expect(snap.get('statusCategory')).toBe('completed');
      return snap;
    });
    expect(afterB.get('lastAutomation.ancestors')).toEqual([a.id, b.id]);
    await issueWrite(ws, ref, afterA, afterB);
    expect((await runs(ws, a.id)).size).toBe(1);
    expect((await runs(ws, b.id)).size).toBe(1);
    expect((await configRef(ws, a.id).get()).get('runCount')).toBe(1);
  });

  it('chains a system comment with the same root and prevents comment recursion', async () => {
    const { ws, teamId } = await workspace();
    const ref = await issue(ws, teamId);
    const rule = await configure(ws, { type: 'comment.created' }, [{ type: 'add_comment', body: 'Automatic reply' }]);
    const comment = ref.collection('comments').doc();
    await comment.create({ id: comment.id, issueId: ref.id, authorId: owner.uid, body: 'Hello', via: 'web' });
    const emit = (data: DocumentSnapshot) => onCommentCreated.run({
      ...sourceEvent(), params: { ws, issueId: ref.id, commentId: data.id }, data,
    } as Parameters<typeof onCommentCreated.run>[0]);
    await emit(await comment.get());
    const replies = (await ref.collection('comments').limit(5).get()).docs.filter((doc) => doc.get('via') === 'automation');
    expect(replies).toHaveLength(1);
    await emit(replies[0]!);
    expect((await runs(ws, rule.id)).size).toBe(1);
  });

  it('caps hourly runs, records the cap once and starts a new window', async () => {
    const { ws, teamId } = await workspace();
    const ref = await issue(ws, teamId);
    const rule = await configure(ws, { type: 'issue.priority_changed' }, [{ type: 'add_comment', body: 'Ran' }]);
    const automation = configRef(ws, rule.id);
    const hour = Math.floor(Date.now() / 3_600_000);
    await automation.update({ rateWindow: hour, rateCount: MAX_AUTOMATION_RUNS_PER_HOUR - 1 });
    await edit(ws, ref, { priority: 1 });
    await edit(ws, ref, { priority: 2 });
    await edit(ws, ref, { priority: 3 });
    expect((await runs(ws, rule.id)).size).toBe(1);
    expect((await automation.get()).get('lastError')).toMatch(/Hourly/);
    await automation.update({ rateWindow: hour - 1 });
    await edit(ws, ref, { priority: 4 });
    expect((await runs(ws, rule.id)).size).toBe(2);
    expect((await automation.get()).get('lastError')).toBeUndefined();
  });

  it('exposes admin-only CRUD and dry-run returns planned actions without applying any', async () => {
    const { ws, teamId, status } = await workspace();
    const ref = await issue(ws, teamId);
    const credential = async (actor: Actor, scopes: string[]) =>
      (await createApiToken(actor, { workspaceId: ws, name: 'Automation API', scopes })).token;
    const admin = await credential(owner, ['admin']);
    const restricted = await credential(owner, ['read']);
    const nonAdmin = await credential(member, ['read']);
    const input = {
      name: 'Preview', enabled: false, teamIds: [teamId],
      trigger: { type: 'issue.status_changed', from: { statusId: status('started') } },
      actions: [{ type: 'add_comment', body: 'Would comment' }, { type: 'set_priority', priority: 1 }],
    };
    for (const token of [restricted, nonAdmin]) expect((await call(ws, '', token, 'POST', input)).status).toBe(403);
    const created = await call<Automation>(ws, '', admin, 'POST', input);
    expect(created.status).toBe(201);
    const { id } = created.body.data;
    expect((await call<Automation[]>(ws, '', admin)).body.data.map((a) => a.id)).toEqual([id]);
    expect((await call<Automation>(ws, `/${id}`, admin)).body.data).toEqual(created.body.data);
    const before = await ref.get();
    const ruleBefore = await configRef(ws, id).get();
    const previewToken = await credential(owner, ['admin']);
    const tokenRef = db.doc(`workspaces/${ws}/apiTokens/${previewToken.split('.')[1]}`);
    const preview = await call<{ actions: AutomationAction[] }>(ws, `/${id}/test`, previewToken, 'POST', {
      issueId: ref.id, before: { statusId: status('started'), statusCategory: 'started' },
    });
    expect(preview.status).toBe(200);
    expect(preview.body.data.actions).toEqual(input.actions);
    expect((await tokenRef.get()).get('lastUsedAt')).toBeNull();
    expect((await ref.get()).updateTime).toEqual(before.updateTime);
    expect((await configRef(ws, id).get()).updateTime).toEqual(ruleBefore.updateTime);
    expect((await ref.collection('comments').limit(1).get()).empty).toBe(true);
    expect((await call(ws, `/${id}/runs?limit=1`, admin)).body.data).toEqual([]);
    expect((await call<Automation>(ws, `/${id}`, admin, 'PATCH', { enabled: true, teamIds: null })).body.data)
      .toMatchObject({ enabled: true });
    expect((await configRef(ws, id).get()).get('teamIds')).toBeUndefined();
    expect((await call(ws, `/${id}`, admin, 'DELETE')).body.data).toEqual({ id, deleted: true });
    expect((await call(ws, `/${id}`, admin)).status).toBe(404);
    const openapi = buildOpenApi();
    expect(openapi.paths['/workspaces/{workspaceId}/automations/{automationId}/test']?.post)
      .toMatchObject({ 'x-brainiac-permission': 'automations.manage', responses: { 200: expect.any(Object) } });
  });

  it('ignores definitions written under legacy client rules without server creator bindings', async () => {
    const { ws, teamId } = await workspace();
    const ref = await issue(ws, teamId);
    const rule = await configure(ws, { type: 'issue.priority_changed' }, [{ type: 'add_comment', body: 'Managed' }]);
    const forged = automationCollection(ws).doc();
    await forged.create({
      ...rule, id: forged.id, creatorMembershipGeneration: 0,
      actions: [{ type: 'add_comment', body: 'Forged' }],
    });
    await edit(ws, ref, { priority: 2 });
    expect((await runs(ws, forged.id)).empty).toBe(true);
    const comments = await ref.collection('comments').limit(5).get();
    expect(comments.docs.map((doc) => doc.get('body'))).toEqual(['Managed']);
  });

  it('enforces the workspace limit across concurrent creates', async () => {
    const { ws } = await workspace();
    const config = await configure(ws, { type: 'issue.created' }, [{ type: 'set_priority', priority: 1 }]);
    const batch = db.batch();
    const configs = automationCollection(ws);
    for (let i = 0; i < MAX_WORKSPACE_AUTOMATIONS - 2; i++) {
      const ref = configs.doc();
      batch.create(ref, { ...config, id: ref.id, enabled: false });
    }
    await batch.commit();
    const results = await Promise.allSettled([
      configure(ws, config.trigger, config.actions), configure(ws, config.trigger, config.actions),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: 'resource-exhausted' }) }),
    ]);
    expect((await configs.limit(MAX_WORKSPACE_AUTOMATIONS + 1).get()).size).toBe(MAX_WORKSPACE_AUTOMATIONS);
  }, 15_000);

  it('queues one targeted webhook delivery through the shared queue', async () => {
    const { ws, teamId, root } = await workspace();
    const ref = await issue(ws, teamId);
    const webhook = root.collection('webhooks').doc();
    await webhook.create({
      enabled: true, enabledAt: Date.now(), teamIds: [teamId], events: ['project.updated'],
      createdBy: owner.uid, creatorMembershipGeneration: 0, consecutiveFailures: 0,
    });
    const rule = await configure(ws, { type: 'issue.priority_changed' }, [
      { type: 'send_webhook', webhookId: webhook.id }, { type: 'send_webhook', webhookId: webhook.id },
    ]);
    const { before, after } = await edit(ws, ref, { priority: 1 });
    await issueWrite(ws, ref, before, after);
    const run = (await runs(ws, rule.id)).docs[0]!;
    const jobs = await webhookDeliveries.where('webhookId', '==', webhook.id).limit(5).get();
    expect(jobs.docs.map((doc) => doc.data())).toEqual([expect.objectContaining({
      event: 'automation.run', sourceEventId: run.id, webhookId: webhook.id, teamIds: [teamId],
    })]);
  });

  it('scans unarchived in-window issues and runs due_soon at most once per issue and day', async () => {
    const { ws, teamId } = await workspace();
    const due = await issue(ws, teamId, '2026-12-11');
    const archived = await issue(ws, teamId, '2026-12-10');
    const beyond = await issue(ws, teamId, '2026-12-12');
    await archived.update({ archivedAt: Date.now() });
    const rule = await configure(ws, { type: 'issue.due_soon', days: 2 }, [{ type: 'add_comment', body: 'Due soon' }], owner, [teamId]);
    try {
      await Promise.all([runDueSoonAutomations('2026-12-09'), runDueSoonAutomations('2026-12-09')]);
      expect((await due.collection('comments').limit(5).get()).size).toBe(1);
      expect((await archived.collection('comments').limit(5).get()).empty).toBe(true);
      expect((await beyond.collection('comments').limit(5).get()).empty).toBe(true);
      expect((await runs(ws, rule.id)).size).toBe(1);
      await runDueSoonAutomations('2026-12-10');
      expect((await due.collection('comments').limit(5).get()).size).toBe(2);
      expect((await beyond.collection('comments').limit(5).get()).size).toBe(1);
    } finally {
      await updateAutomation(owner, ws, rule.id, { enabled: false });
    }
  }, 20_000);
});
