import { randomUUID } from 'node:crypto';
import type { ClaimedRun } from '@brainiac/domain';
import type { DocumentReference, DocumentSnapshot } from '@brainiac/localdb/admin';
import type { Request, Response } from '../../src/platform/https.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { apiHandler } from '../../src/api/index.js';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { idle } from '../../src/platform/events.js';
import { agentAction, runsCol, sweepStaleRuns } from '../../src/services/agents.js';
import { downloadAttachment } from '../../src/services/attachments.js';
import { createAutomation } from '../../src/services/automations.js';
import { createIssue, updateIssue } from '../../src/services/issues.js';
import { createApiToken, createWorkspace } from '../../src/services/workspaces.js';
import { onIssueWritten } from '../../src/triggers/issues.js';

let owner: Actor;
let member: Actor;
let guest: Actor;

beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  const [o, m, g] = await Promise.all(['owner', 'member', 'guest'].map((n) => auth.createUser({ email: `agents-${n}-${suffix}@example.test` })));
  owner = { uid: o!.uid, email: o!.email!, via: 'web' };
  member = { uid: m!.uid, email: m!.email!, via: 'web' };
  guest = { uid: g!.uid, email: g!.email!, via: 'web' };
});

const act = <T>(actor: Actor, input: unknown) => agentAction(actor, input) as Promise<T>;

async function setup(opts: { previewUrlTemplate?: string } = {}) {
  const { workspaceId: ws, teamId } = await createWorkspace(owner, { name: 'Agent tests', slug: `agt-${randomUUID().slice(0, 12)}`, kind: 'organization' });
  const root = db.doc(`workspaces/${ws}`);
  await root.collection('members').doc(member.uid).create({ userId: member.uid, role: 'member', deactivated: false, teamIds: [teamId], email: member.email, displayName: 'Mia' });
  await root.collection('members').doc(guest.uid).create({ userId: guest.uid, role: 'guest', deactivated: false, teamIds: [teamId], email: guest.email, displayName: 'Gus' });
  const { repoId } = await act<{ repoId: string }>(owner, {
    action: 'createRepo', workspaceId: ws,
    repo: { name: 'Web', repoUrl: 'https://github.com/acme/web', testCommand: 'npm test', previewUrlTemplate: opts.previewUrlTemplate ?? '' },
  });
  const { deviceId, token } = await act<{ deviceId: string; token: string }>(owner, { action: 'createDevice', workspaceId: ws, device: { name: 'Mac mini', maxConcurrent: 1 } });
  await act(owner, { action: 'updateDevice', workspaceId: ws, deviceId, patch: { repos: { [repoId]: { paradevProjectId: 'proj-1' } } } });
  const issue = await createIssue(owner, ws, { teamId, title: 'Fix the login redirect', assigneeIds: [member.uid] });
  const statuses = await root.collection('statuses').where('teamId', '==', teamId).limit(25).get();
  const status = (name: string) => statuses.docs.find((d) => d.get('name') === name)!.id;
  return { ws, teamId, root, repoId, deviceId, token, issue, status };
}

async function runner<T>(token: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) {
  const url = `/api/v1/runner/${path}`;
  const all: Record<string, string> = { authorization: `Bearer ${token}`, ...headers };
  const req = { method: 'POST', url, path: url, body, socket: { remoteAddress: '127.0.0.1' }, get: (h: string) => all[h.toLowerCase()] } as unknown as Request;
  let status = 200;
  let result: unknown;
  const res = {
    set: () => res, vary: () => res, headersSent: false, destroyed: false,
    status(code: number) { status = code; return res; },
    json(data: unknown) { result = data; return res; },
    end() { return res; },
  } as unknown as Response;
  await apiHandler(req, res);
  return { status, body: result as { data: T; error?: { code: string; message: string } } };
}

async function api<T>(token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const url = `/api/v1${path}`;
  const all: Record<string, string> = { authorization: `Bearer ${token}`, ...headers };
  const req = { method, url, path: url.split('?')[0], body, socket: { remoteAddress: '127.0.0.1' }, get: (h: string) => all[h.toLowerCase()] } as unknown as Request;
  let status = 200;
  let result: unknown;
  const res = {
    set: () => res, vary: () => res,
    status(code: number) { status = code; return res; },
    json(data: unknown) { result = data; return res; },
  } as unknown as Response;
  await apiHandler(req, res);
  return { status, body: result as { data: T; error?: { code: string; message: string } } };
}

const heartbeat = (token: string, extra: Record<string, unknown> = {}) => runner<{ device: { name: string }; stop: { runId: string; cancel: boolean }[] }>(token, 'heartbeat', {
  runnerVersion: '0.1.0', hostname: 'mac-mini', platform: 'darwin', agents: ['claude'], allowAnyUser: false,
  runAsEmails: [member.email!.toUpperCase(), owner.email], localProjects: [{ id: 'proj-1', name: 'web (macmini)', repoUrl: 'https://github.com/acme/web' }],
  ...extra,
});

describe('agent runs', { timeout: 30_000 }, () => {
  it('lets only admins register devices and stores the token hashed', async () => {
    const { ws, deviceId, token, root } = await setup();
    expect(token).toMatch(new RegExp(`^brd_${ws}\\.${deviceId}\\.`));
    const secret = await root.collection('deviceSecrets').doc(deviceId).get();
    expect(secret.get('hash')).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(secret.data())).not.toContain(token.split('.')[2]!);
    await expect(act(member, { action: 'createDevice', workspaceId: ws, device: { name: 'Mine' } })).rejects.toThrow(/agents.manage/);
    await expect(act(member, { action: 'createRepo', workspaceId: ws, repo: { name: 'x', repoUrl: 'https://github.com/a/b' } })).rejects.toThrow(/agents.manage/);
    const { token: pat } = await createApiToken(owner, { workspaceId: ws, name: 'admin', scopes: ['admin'], expiresInDays: null });
    await expect(agentAction({ ...owner, token: { id: 't', workspaceId: ws, scopes: ['admin'], membershipGeneration: 0 } }, { action: 'createDevice', workspaceId: ws, device: { name: 'x' } }))
      .rejects.toThrow(/signed-in Brainiac session/);
    expect(pat).toMatch(/^brp_/);
  });

  it('rejects bad tokens, user tokens and browsers on the runner API', async () => {
    const { ws, token } = await setup();
    expect((await runner(token.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')), 'heartbeat', {})).status).toBe(401);
    const { token: pat } = await createApiToken(owner, { workspaceId: ws, name: 'admin', scopes: ['admin'], expiresInDays: null });
    expect((await runner(pat, 'claim')).status).toBe(401);
    expect((await runner(token, 'claim', {}, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await heartbeat(token, { localProjects: 'nope' })).status).toBe(400);
  });

  it('queues from the title alone, only with code set up and an eligible device', async () => {
    const { ws, issue, token, root } = await setup();
    // The device hasn't checked in, so it has no identity for the developer yet.
    await expect(act(member, { action: 'startRun', workspaceId: ws, issueId: issue.id })).rejects.toThrow(/Mac mini: Device has no identity/);
    await expect(act(guest, { action: 'startRun', workspaceId: ws, issueId: issue.id })).rejects.toThrow(/agents.run/);
    expect((await heartbeat(token)).status).toBe(200);
    const device = (await root.collection('devices').limit(1).get()).docs[0]!;
    expect(device.get('runAsEmails')).toContain(member.email!.toLowerCase());
    expect(device.get('localProjects')).toEqual([{ id: 'proj-1', name: 'web (macmini)', repoUrl: 'https://github.com/acme/web' }]);
    const run = await act<{ id: string; status: string; branch: string; runAsUserId: string }>(member, { action: 'startRun', workspaceId: ws, issueId: issue.id });
    expect(run).toMatchObject({ status: 'queued', runAsUserId: member.uid, branch: expect.stringMatching(/^brainiac\/[a-z]+-1-fix-the-login-redirect$/) });
    await expect(act(member, { action: 'startRun', workspaceId: ws, issueId: issue.id })).rejects.toThrow(/already working/);
    const comments = await root.collection(`issues/${issue.id}/comments`).where('via', '==', 'agent').limit(5).get();
    expect(comments.docs[0]!.get('body')).toMatch(/Agent run queued for \*\*Mac mini\*\*/);
  });

  it('runs end to end: claim, start, PR, preview, review leaves the issue for the PR checks', async () => {
    const { ws, issue, token, root, status } = await setup({ previewUrlTemplate: 'https://web--pr{pr}.web.app' });
    await heartbeat(token);
    const run = await act<{ id: string }>(member, { action: 'startRun', workspaceId: ws, issueId: issue.id });

    const claimed = await runner<ClaimedRun | null>(token, 'claim');
    expect(claimed.status).toBe(200);
    expect(claimed.body.data).toMatchObject({ run: { id: run.id, runAsEmail: member.email }, mapping: { paradevProjectId: 'proj-1' }, repo: { testCommand: 'npm test' } });
    expect(claimed.body.data!.prompt).toContain(`brainiac-runner report --run ${run.id}`);
    // Capacity is 1: nothing else to claim.
    expect((await runner(token, 'claim')).body.data).toBeNull();

    expect((await runner(token, `runs/${run.id}/report`, { status: 'running', externalId: 'ws-1', externalUrl: 'https://app.paradev.com/workspaces/ws-1' })).status).toBe(200);
    expect((await runner(token, `runs/${run.id}/report`, { prUrl: 'https://github.com/acme/web/pull/42' })).status).toBe(200);
    let doc = (await runsCol(ws).doc(run.id).get()).data()!;
    expect(doc).toMatchObject({ status: 'running', externalId: 'ws-1', prUrl: 'https://github.com/acme/web/pull/42', previewUrl: 'https://web--pr42.web.app/' });

    expect((await runner(token, `runs/${run.id}/report`, { status: 'review', summary: 'Added ?next handling with an allow list' })).status).toBe(200);
    doc = (await runsCol(ws).doc(run.id).get()).data()!;
    expect(doc).toMatchObject({ status: 'review', summary: 'Added ?next handling with an allow list', finishedAt: expect.any(Number) });
    // What the agent wrote up is kept as a project document, so the Docs page shows it.
    const runNotes = (await root.collection('documents').doc(`run-${run.id}`).get()).data()!;
    expect(runNotes).toMatchObject({ teamId: doc.teamId, content: 'Added ?next handling with an allow list\n', issueIds: [], archivedAt: null, source: 'agent' });
    expect(runNotes.title).toContain('agent notes');
    // A picture a document shows is kept as a file of the task, once.
    const picture = { path: 'docs/media/shot.png', data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]).toString('base64') };
    const first = await runner<{ url: string }>(token, `runs/${run.id}/files`, picture);
    expect(first.body.data!.url).toContain(`/issues/${issue.id}/attachments/`);
    expect((await runner<{ url: string }>(token, `runs/${run.id}/files`, picture)).body.data).toEqual(first.body.data);
    expect((await runner(token, `runs/${run.id}/files`, { path: 'a.exe', data: 'AAAA' })).status).toBe(400);
    // The Docs page can read it back once the server has checked it.
    await idle();
    const [attachmentId] = first.body.data!.url.split('/').slice(-2);
    expect((await downloadAttachment(member, ws, issue.id, attachmentId!)).contentType).toBe('image/png');
    // A Markdown file the branch adds is a document of the project; reporting it again updates that document.
    for (const content of ['# Launch plan\n\nFirst.', '# Launch plan\n\nSecond.']) {
      expect((await runner(token, `runs/${run.id}/report`, { status: 'review', documents: [{ path: 'docs/plan.md', content }] })).status).toBe(200);
    }
    const written = (await root.collection('documents').where('title', '==', 'Launch plan').get()).docs.map((d) => d.data());
    expect(written).toEqual([expect.objectContaining({ teamId: doc.teamId, content: '# Launch plan\n\nSecond.', version: 2, source: 'agent' })]);
    const updated = (await root.collection('issues').doc(issue.id).get()).data()!;
    // A PR is on the way: the task moves to In Review only once its checks pass.
    expect(updated.statusId).not.toBe(status('In Review'));
    expect((await root.collection('agentBriefs').doc(issue.id).get()).get('activeRunId')).toBeNull();
    const notes = await db.collection(`users/${member.uid}/notifications`).where('kind', '==', 'agent_run').limit(5).get();
    expect(notes.docs.map((n) => n.get('title'))).toContain(`Task started on ${issue.identifier}: ${issue.title}`);
    expect(notes.docs.map((n) => n.get('title'))).toContain(`PR ready for review on ${issue.identifier}`);
    const events = await runsCol(ws).doc(run.id).collection('events').limit(20).get();
    expect(events.docs.map((e) => e.get('kind')).sort()).toEqual(['pr', 'preview', 'status', 'status', 'status', 'status']);
    // The run left the device's active list; the runner is told to stop tracking it.
    const hb = await heartbeat(token, { activeRunIds: [run.id] });
    expect(hb.body.data.stop).toEqual([{ runId: run.id, status: 'review', cancel: false }]);
  });

  it('keeps devices to their own runs and lets members cancel', async () => {
    const { ws, issue, token, deviceId } = await setup();
    const other = await act<{ deviceId: string; token: string }>(owner, { action: 'createDevice', workspaceId: ws, device: { name: 'Other' } });
    await heartbeat(token);
    const run = await act<{ id: string; candidateDeviceIds: string[] }>(member, { action: 'startRun', workspaceId: ws, issueId: issue.id, deviceId });
    expect(run.candidateDeviceIds).toEqual([deviceId]);
    expect((await runner(other.token, 'claim')).body.data).toBeNull();
    await runner(token, 'claim');
    expect((await runner(other.token, `runs/${run.id}/report`, { status: 'review' })).status).toBe(404);

    await act(member, { action: 'cancelRun', workspaceId: ws, runId: run.id });
    expect((await runsCol(ws).doc(run.id).get()).get('status')).toBe('canceled');
    const hb = await heartbeat(token, { activeRunIds: [run.id] });
    expect(hb.body.data.stop).toEqual([{ runId: run.id, status: 'canceled', cancel: true }]);
    // Late reports from the agent are ignored rather than reviving the run.
    expect((await runner(token, `runs/${run.id}/report`, { status: 'review' })).body.data).toEqual({ status: 'canceled', ignored: true });
  });

  it('limits how many of a person\'s runs work at once; the others wait in the queue', async () => {
    const { ws, teamId, deviceId, issue, token } = await setup();
    await act(owner, { action: 'updateDevice', workspaceId: ws, deviceId, patch: { maxConcurrent: 3 } });
    await heartbeat(token);
    const second = await createIssue(owner, ws, { teamId, title: 'Fix the logout redirect', assigneeIds: [member.uid] });
    const runs: string[] = [];
    for (const i of [issue, second]) {
      runs.push((await act<{ id: string }>(member, { action: 'startRun', workspaceId: ws, issueId: i.id })).id);
      // Queued in this order even when both land in the same millisecond.
      await runsCol(ws).doc(runs.at(-1)!).update({ createdAt: runs.length });
    }
    await expect(act(member, { action: 'setWorkers', workspaceId: ws, maxParallel: 0 })).rejects.toThrow();
    await expect(act(guest, { action: 'setWorkers', workspaceId: ws, maxParallel: 1 })).rejects.toThrow(/agents.run/);
    await act(member, { action: 'setWorkers', workspaceId: ws, maxParallel: 1 });
    expect((await runner<ClaimedRun | null>(token, 'claim')).body.data?.run.id).toBe(runs[0]);
    // The device has room, but the person's limit is reached.
    expect((await runner(token, 'claim')).body.data).toBeNull();
    expect((await runsCol(ws).doc(runs[1]!).get()).get('status')).toBe('queued');
    // The limit never turned automatic start on.
    expect((await db.doc(`workspaces/${ws}/agentPrefs/${member.uid}`).get()).data()).toMatchObject({ mode: 'off', maxParallel: 1 });
    await act(member, { action: 'setWorkers', workspaceId: ws, maxParallel: 2 });
    expect((await runner<ClaimedRun | null>(token, 'claim')).body.data?.run.id).toBe(runs[1]);
  });

  it('puts runs back in the queue when a device claims but never starts them', async () => {
    const { ws, issue, token } = await setup();
    await heartbeat(token);
    const run = await act<{ id: string }>(member, { action: 'startRun', workspaceId: ws, issueId: issue.id });
    await runner(token, 'claim');
    await runsCol(ws).doc(run.id).update({ leaseExpiresAt: Date.now() - 1000 });
    await sweepStaleRuns();
    expect((await runsCol(ws).doc(run.id).get()).data()).toMatchObject({ status: 'queued', attempt: 2, deviceId: null });
    await runner(token, 'claim');
    await runsCol(ws).doc(run.id).update({ leaseExpiresAt: Date.now() - 1000, attempt: 3 });
    await sweepStaleRuns();
    expect((await runsCol(ws).doc(run.id).get()).data()).toMatchObject({ status: 'failed', error: expect.stringContaining('did not start') });
  });

  it('moves a task the agent could not do to Blocked, and takes it back on a reply', async () => {
    const { ws, issue, token, status, root } = await setup();
    await heartbeat(token);
    const run = await act<{ id: string }>(member, { action: 'startRun', workspaceId: ws, issueId: issue.id });
    await runner(token, 'claim');
    await runner(token, `runs/${run.id}/report`, { status: 'running' });
    await runner(token, `runs/${run.id}/messages`, { messages: [], chat: true });
    const taskRef = root.collection('issues').doc(issue.id);
    await taskRef.update({ statusId: status('In Progress'), statusCategory: 'started' });
    await runner(token, `runs/${run.id}/report`, { status: 'failed', error: 'No access to the API' });
    expect((await taskRef.get()).data()).toMatchObject({ statusId: status('Blocked'), statusCategory: 'blocked' });

    await act(member, { action: 'sendMessage', workspaceId: ws, runId: run.id, text: 'Use the mock' });
    expect((await runsCol(ws).doc(run.id).get()).data()).toMatchObject({ status: 'running', error: null });
    expect((await taskRef.get()).get('statusCategory')).toBe('started');
    expect((await runner(token, `runs/${run.id}/input`)).body.data).toEqual({ text: 'Use the mock', retry: true });

    // A question leaves it Blocked until someone answers.
    await runner(token, `runs/${run.id}/messages`, { messages: [], waiting: true });
    expect((await taskRef.get()).data()).toMatchObject({ statusId: status('Blocked'), statusCategory: 'blocked' });
    await act(member, { action: 'sendMessage', workspaceId: ws, runId: run.id, text: 'Go on' });
    expect((await taskRef.get()).get('statusCategory')).toBe('started');
  });

  it('starting a task that is waiting moves it to In progress on the caller’s own PC', async () => {
    const { ws, issue, token, status, root } = await setup();
    await heartbeat(token);
    await act(owner, { action: 'createDevice', workspaceId: ws, device: { name: 'Mia PC' } });
    const mine = await act<{ deviceId: string; token: string }>(member, { action: 'createDevice', workspaceId: ws, device: { name: 'This PC', adapter: 'command' } });
    await heartbeat(mine.token);
    await act(member, { action: 'startTask', workspaceId: ws, issueId: issue.id });
    expect((await root.collection('issues').doc(issue.id).get()).data()).toMatchObject({ statusId: status('In Progress'), statusCategory: 'started' });
  });

  it('starts an agent from an automation', async () => {
    const { ws, issue, token, status, root } = await setup();
    await heartbeat(token);
    await createAutomation(owner, ws, {
      name: 'Agent on In Progress', trigger: { type: 'issue.status_changed', to: { statusCategory: 'started' } },
      actions: [{ type: 'start_agent_run', deviceId: null }],
    });
    await move(ws, root.collection('issues').doc(issue.id), status('In Progress'));
    const runs = await runsCol(ws).limit(10).get();
    expect(runs.docs.map((r) => r.data())).toEqual([expect.objectContaining({ issueId: issue.id, via: 'automation', requestedBy: owner.uid, runAsUserId: member.uid })]);
    const automationRuns = await root.collection('automations').limit(1).get().then((s) => s.docs[0]!.ref.collection('runs').limit(10).get());
    expect(automationRuns.docs.every((r) => !r.get('error'))).toBe(true);
  });

  it('exposes runs over REST/MCP, with human approval before an agent starts a run', async () => {
    const { ws, issue, token } = await setup();
    await heartbeat(token);
    const { token: pat } = await createApiToken(member, { workspaceId: ws, name: 'agent', scopes: ['read', 'issues:write'], expiresInDays: null });
    const targets = await api<{ devices: { name: string; online: boolean }[] }>(pat, 'GET', `/workspaces/${ws}/agent-targets`);
    expect(targets.body.data.devices).toEqual([expect.objectContaining({ name: 'Mac mini', online: true })]);
    const held = await api(pat, 'POST', `/workspaces/${ws}/issues/${issue.id}/agent-runs`, {}, { 'x-brainiac-agent': 'mcp' });
    expect(held.status).toBe(412);
    expect(held.body.error!.message).toMatch(/Approval required/);
    const started = await api<{ id: string }>(pat, 'POST', `/workspaces/${ws}/issues/${issue.id}/agent-runs`, {});
    expect(started.status).toBe(201);
    const list = await api<{ id: string }[]>(pat, 'GET', `/workspaces/${ws}/agent-runs?issueId=${issue.identifier}`);
    expect(list.body.data.map((r) => r.id)).toEqual([started.body.data.id]);
  });
});

async function move(ws: string, ref: DocumentReference, statusId: string) {
  const before: DocumentSnapshot = await ref.get();
  await updateIssue(owner, ws, ref.id, { statusId });
  const after = await ref.get();
  const event = { id: randomUUID(), time: new Date().toISOString(), specversion: '1.0' as const, source: 'test', params: { ws, issueId: ref.id }, data: { before, after } };
  await onIssueWritten.run(event as Parameters<typeof onIssueWritten.run>[0]);
}

describe('AI accounts', () => {
  it('lets an admin pick one signed-in account per agent', async () => {
    const { ws, root, deviceId, token } = await setup();
    const second = await act<{ deviceId: string; token: string }>(owner, { action: 'createDevice', workspaceId: ws, device: { name: 'Laptop' } });
    const account = (id: string) => ({ id, agent: 'claude', profile: 'default', email: 'dev@example.test', plan: 'max', method: 'subscription' });
    const beat = (t: string, id: string) => runner(t, 'heartbeat', { runnerVersion: '0.1.0', hostname: 'host', platform: 'linux', agents: ['claude'], accounts: [account(id)] });
    await beat(token, 'a'.repeat(16));
    await beat(second.token, 'b'.repeat(16));
    const selected = async (id: string) => (await root.collection('devices').doc(id).get()).get('selectedAccounts') ?? {};
    const pick = (actor: Actor, selection: unknown) => act(actor, { action: 'selectAiAccount', workspaceId: ws, agent: 'claude', selection });

    await pick(owner, { deviceId, accountId: 'a'.repeat(16) });
    expect(await selected(deviceId)).toEqual({ claude: 'a'.repeat(16) });
    await pick(owner, { deviceId: second.deviceId, accountId: 'b'.repeat(16) });
    expect(await selected(deviceId)).toEqual({});
    expect(await selected(second.deviceId)).toEqual({ claude: 'b'.repeat(16) });

    await expect(pick(owner, { deviceId, accountId: 'c'.repeat(16) })).rejects.toThrow(/no longer signed in/);
    await expect(pick(member, null)).rejects.toThrow();
    await pick(owner, null);
    expect(await selected(second.deviceId)).toEqual({});
  });

  it('uses the member agent priority for runs, falls back when #1 is unavailable, and sends priority on claim', async () => {
    const { ws, teamId, issue, token } = await setup();
    await act(member, { action: 'setAgentPriority', workspaceId: ws, priority: ['antigravity', 'codex', 'claude'] });
    expect((await heartbeat(token, { agents: ['claude', 'codex', 'antigravity'] })).status).toBe(200);
    const run = await act<{ id: string; agent: string }>(member, { action: 'startRun', workspaceId: ws, issueId: issue.id });
    expect(run.agent).toBe('antigravity');
    const claimed = await runner<ClaimedRun>(token, 'claim');
    expect(claimed.status).toBe(200);
    expect(claimed.body.data.run.agent).toBe('antigravity');
    expect(claimed.body.data.run.agentPriority).toEqual(['antigravity', 'codex', 'claude']);

    // When the device does not have #1 (antigravity), dispatch falls back to #2 (codex) instead of claude.
    await act(member, { action: 'cancelRun', workspaceId: ws, runId: run.id });
    expect((await heartbeat(token, { agents: ['claude', 'codex'] })).status).toBe(200);
    const secondIssue = await createIssue(owner, ws, { teamId, title: 'Fallback check', assigneeIds: [member.uid] });
    const fallbackRun = await act<{ id: string; agent: string }>(member, { action: 'startRun', workspaceId: ws, issueId: secondIssue.id });
    expect(fallbackRun.agent).toBe('codex');
  });
});
