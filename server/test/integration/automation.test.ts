import { randomUUID } from 'node:crypto';
import { CHECKS_SETTLE_MS, type AgentRun, type ClaimedRun } from '@brainiac/domain';
import type { Request, Response } from '../../src/platform/https.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiHandler } from '../../src/api/index.js';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { connectGithub, disconnectGithub, setGithubCliForTests } from '../../src/github/connect.js';
import { setGithubHttpForTests, type HttpRequest } from '../../src/github/http.js';
import { agentAction, runsCol } from '../../src/services/agents.js';
import { onAssignment } from '../../src/services/auto-start.js';
import { bucket } from '../../src/platform/storage.js';
import { createIssue } from '../../src/services/issues.js';
import { mergeOnDone, sweepMergedBuilds, sweepOpenPrs } from '../../src/services/pull-requests.js';
import { createWorkspace } from '../../src/services/workspaces.js';

// ---------------------------------------------------------------- a GitHub that remembers one pull request

const gh = { calls: [] as string[], pr: null as null | { base: string; head: string; sha: string; merged: boolean }, check: 'success', mergeable: 'clean', signedIn: true };
const SHA = 'a'.repeat(40);
setGithubHttpForTests(async (req: HttpRequest) => {
  const path = req.url.replace('https://api.github.com', '');
  gh.calls.push(`${req.method} ${path}`);
  const json = (status: number, body: unknown) => ({ status, headers: {}, text: JSON.stringify(body) });
  if (req.headers.Authorization !== 'Bearer gho_test') return json(401, {});
  if (path === '/user') return json(200, { login: 'mia' });
  const pr = () => ({
    number: 5, html_url: 'https://github.com/acme/web/pull/5', state: gh.pr!.merged ? 'closed' : 'open', merged: gh.pr!.merged, mergeable_state: gh.mergeable,
    head: { ref: gh.pr!.head, sha: gh.pr!.sha, repo: { full_name: 'acme/web' } }, base: { ref: gh.pr!.base },
  });
  if (path === '/repos/acme/web/branches?per_page=100') return json(200, [{ name: 'main' }, { name: 'release' }]);
  if (path === '/repos/acme/web/pulls' && req.method === 'POST') {
    const body = JSON.parse(req.body!) as { base: string; head: string };
    gh.pr = { base: body.base, head: body.head, sha: SHA, merged: false };
    return json(201, pr());
  }
  if (path === '/repos/acme/web/pulls/5') return json(200, pr());
  if (path.endsWith('/check-runs?per_page=100')) return json(200, { check_runs: gh.check === 'none' ? [] : [gh.check === 'pending' ? { status: 'in_progress', conclusion: null } : { status: 'completed', conclusion: gh.check }] });
  if (path.endsWith('/status')) return json(200, { state: 'pending', total_count: 0 });
  if (path === '/repos/acme/web/pulls/5/merge') { gh.pr!.merged = true; return json(200, { merged: true, sha: 'b'.repeat(40) }); }
  if (req.method === 'DELETE' && path.startsWith('/repos/acme/web/git/refs/heads/')) return json(204, {});
  if (path === `/repos/acme/web/commits/${'b'.repeat(40)}`) return json(200, { parents: [] });
  return json(404, { message: 'Not Found' });
});

let owner: Actor;
let member: Actor;
let other: Actor;

beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  const [o, m, x] = await Promise.all(['owner', 'member', 'other'].map((n) => auth.createUser({ email: `auto-${n}-${suffix}@example.test` })));
  owner = { uid: o!.uid, email: o!.email!, via: 'web' };
  member = { uid: m!.uid, email: m!.email!, via: 'web' };
  other = { uid: x!.uid, email: x!.email!, via: 'web' };
});
beforeEach(() => { gh.calls = []; gh.pr = null; gh.check = 'success'; gh.mergeable = 'clean'; gh.signedIn = true; });
setGithubCliForTests(async () => (gh.signedIn ? 'gho_test' : null), async () => ({ code: 'ABCD-1234', url: 'https://github.com/login/device' }));

const act = <T>(actor: Actor, input: unknown) => agentAction(actor, input) as Promise<T>;

async function runner<T>(token: string, path: string, body: unknown = {}) {
  const url = `/api/v1/runner/${path}`;
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  const req = { method: 'POST', url, path: url, body, socket: { remoteAddress: '127.0.0.1' }, get: (h: string) => headers[h.toLowerCase()] } as unknown as Request;
  let result: unknown;
  const res = { set: () => res, vary: () => res, status: () => res, json(d: unknown) { result = d; return res; }, end: () => res } as unknown as Response;
  await apiHandler(req, res);
  return (result as { data: T }).data;
}

const beat = (token: string) => runner<{ picks: { issueId: string; prompt: string }[] }>(token, 'heartbeat', { runnerVersion: '0.1.0', hostname: 'pc', platform: 'win32', agents: ['claude'] });

/** A workspace where Mia connected her own PC the way the popup does, with no other setup. */
async function setup(repos = ['web']) {
  const { workspaceId: ws, teamId } = await createWorkspace(owner, { name: 'Auto', slug: `auto-${randomUUID().slice(0, 12)}`, kind: 'organization' });
  const root = db.doc(`workspaces/${ws}`);
  for (const m of [member, other]) await root.collection('members').doc(m.uid).create({ userId: m.uid, role: 'member', deactivated: false, teamIds: [teamId], email: m.email, displayName: 'Mia' });
  const repoIds: string[] = [];
  for (const name of repos) repoIds.push((await act<{ repoId: string }>(owner, { action: 'createRepo', workspaceId: ws, repo: { name, repoUrl: `https://github.com/acme/${name}` } })).repoId);
  const { token, deviceId } = await act<{ token: string; deviceId: string }>(member, { action: 'createDevice', workspaceId: ws, device: { name: 'Mia’s PC', adapter: 'command' } });
  await beat(token);
  const autoStart = (mode: 'off' | 'ask' | 'auto') => act(member, { action: 'setAutoStart', workspaceId: ws, mode, agent: 'claude' });
  /** Creates a task assigned to Mia and runs what the issue trigger would. */
  const assign = async (title: string, description: string) => {
    const issue = await createIssue(owner, ws, { teamId, title, description, assigneeIds: [member.uid] });
    await onAssignment(ws, issue.id, undefined, (await root.collection('issues').doc(issue.id).get()).data() as never);
    return issue;
  };
  const runs = async () => (await runsCol(ws).get()).docs.map((d) => d.data() as AgentRun);
  const brief = async (id: string) => (await root.collection('agentBriefs').doc(id).get()).data();
  const notes = async () => (await db.collection(`users/${member.uid}/notifications`).where('workspaceId', '==', ws).get()).docs.map((d) => d.get('title') as string);
  return { ws, teamId, root, repoIds, token, deviceId, autoStart, assign, runs, brief, notes };
}

const DESCRIPTION = 'Users lose their page after signing in.\n\n- [ ] Sign-in keeps the URL';

describe('assigned task starts an agent', () => {
  it('does nothing until the person turns it on, then queues a run their own PC can claim', async () => {
    const s = await setup();
    await s.assign('Fix the login redirect', DESCRIPTION);
    expect(await s.runs()).toHaveLength(0);

    await s.autoStart('auto');
    const issue = await s.assign('Fix the second redirect', DESCRIPTION);
    const [run] = await s.runs();
    expect(run).toMatchObject({ issueId: issue.id, status: 'queued', via: 'automation', runAsUserId: member.uid, repoId: s.repoIds[0] });

    const claim = await runner<ClaimedRun>(s.token, 'claim');
    expect(claim.run).toMatchObject({ id: run!.id, own: true });
    expect(claim.mapping.path).toBeNull();
    expect(claim.prompt).toContain('Sign-in keeps the URL');
    expect(claim.prompt).toContain('Brainiac handles the pull request');
  });

  it('asks first when told to, even for a task with no description', async () => {
    const s = await setup();
    await s.autoStart('ask');
    const issue = await s.assign('Fix the login redirect', DESCRIPTION);
    await s.assign('Vague one', '');
    expect(await s.runs()).toHaveLength(0);
    expect((await s.brief(issue.id))?.autoStartedFor).toBe(member.uid);
    expect((await s.notes()).filter((n) => n.includes('Press Start Brainiac'))).toHaveLength(2);
  });

  it('cancels a waiting run when the task is unassigned', async () => {
    const s = await setup();
    await s.autoStart('auto');
    const issue = await s.assign('Fix the login redirect', DESCRIPTION);
    const after = (await s.root.collection('issues').doc(issue.id).get()).data()!;
    await onAssignment(s.ws, issue.id, after as never, { ...after, assigneeIds: [] } as never);
    expect((await s.runs()).map((r) => r.status)).toEqual(['canceled']);
  });

  it('does not start for backlog that was already assigned', async () => {
    const s = await setup();
    await s.autoStart('auto');
    const issue = await createIssue(owner, s.ws, { teamId: s.teamId, title: 'Old task', description: DESCRIPTION, assigneeIds: [member.uid] });
    const data = (await s.root.collection('issues').doc(issue.id).get()).data()!;
    await onAssignment(s.ws, issue.id, undefined, { ...data, lastVia: 'integration', importedBacklog: true } as never);
    await onAssignment(s.ws, issue.id, { ...data, assigneeIds: [] } as never, { ...data, backfilledAt: Date.now() } as never);
    expect(await s.runs()).toHaveLength(0);
  });

  it('picks the repository the task names, and otherwise asks the person’s PC', async () => {
    const s = await setup(['web', 'mobile']);
    await s.autoStart('auto');
    await s.assign('Fix the mobile login', DESCRIPTION);
    expect((await s.runs())[0]!.repoId).toBe(s.repoIds[1]);

    const unclear = await s.assign('Fix the login redirect', DESCRIPTION);
    const { picks } = await beat(s.token);
    expect(picks).toEqual([expect.objectContaining({ issueId: unclear.id })]);
    await runner(s.token, `picks/${unclear.id}`, { answer: `{"repoId":"${s.repoIds[0]}","reason":"It is the web sign-in"}` });
    expect((await s.runs()).find((r) => r.issueId === unclear.id)?.repoId).toBe(s.repoIds[0]);
    expect(await s.runs()).toHaveLength(2);
  });

  it('asks the person when the agent is not sure either', async () => {
    const s = await setup(['web', 'mobile']);
    await s.autoStart('auto');
    const issue = await s.assign('Fix the login redirect', DESCRIPTION);
    await beat(s.token);
    await runner(s.token, `picks/${issue.id}`, { answer: '{"repoId":null}' });
    expect(await s.runs()).toHaveLength(0);
    expect((await s.notes()).join()).toContain('Choose this project’s code');
  });

  it('lets a member manage only their own PC', async () => {
    const s = await setup();
    await expect(act(other, { action: 'rotateDeviceToken', workspaceId: s.ws, deviceId: s.deviceId })).rejects.toThrow(/agents.manage/);
    await expect(act(other, { action: 'deleteDevice', workspaceId: s.ws, deviceId: s.deviceId })).rejects.toThrow(/agents.manage/);
    await expect(act(member, { action: 'rotateDeviceToken', workspaceId: s.ws, deviceId: s.deviceId })).resolves.toMatchObject({ deviceId: s.deviceId });
  });
});

describe('raise and merge', () => {
  /** A finished run of Mia's: the agent pushed its branch. */
  async function ready() {
    // The sign-in belongs to the person, so one left by an earlier test would still count here.
    await disconnectGithub();
    const s = await setup();
    await s.autoStart('auto');
    const issue = await s.assign('Fix the login redirect', DESCRIPTION);
    const claim = await runner<ClaimedRun>(s.token, 'claim');
    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'review', summary: 'Done' });
    const runId = claim.run.id;
    const run = async () => (await runsCol(s.ws).doc(runId).get()).data() as AgentRun;
    const raise = (actor: Actor, base = 'release') => act(actor, { action: 'raisePr', workspaceId: s.ws, runId, base, title: 'Fix', body: '' });
    const merge = (actor: Actor, headSha = SHA) => act(actor, { action: 'mergePr', workspaceId: s.ws, runId, method: 'squash', headSha });
    return { ...s, issue, runId, run, raise, merge };
  }
  const connect = () => connectGithub();

  it('does nothing on GitHub until the person connected and the CLI is signed in', async () => {
    const s = await ready();
    await expect(s.raise(member)).rejects.toThrow(/Connect GitHub first/);
    expect(gh.calls).toHaveLength(0);
    gh.signedIn = false;
    expect(await connectGithub()).toMatchObject({ login: null, code: 'ABCD-1234' });
    await expect(s.raise(member)).rejects.toThrow(/signed out/);
    gh.signedIn = true;
    expect(await connectGithub()).toEqual({ login: 'mia' });
    expect(JSON.stringify((await db.doc('_server/github/items/person').get()).data())).not.toContain('gho_test');
    await disconnectGithub();
    await expect(s.raise(member)).rejects.toThrow(/Connect GitHub first/);
  });

  it('opens the PR into the chosen branch, merges it and closes the task', async () => {
    const s = await ready();
    await connect();
    expect(await act(member, { action: 'listBranches', workspaceId: s.ws, runId: s.runId })).toEqual({ branches: ['main', 'release'], default: 'main' });
    await expect(s.raise(other)).rejects.toThrow(/Only the developer/);
    await s.raise(member);
    expect((await s.run()).pr).toMatchObject({ number: 5, base: 'release', state: 'open', checks: 'passing' });

    await expect(s.merge(other)).rejects.toThrow(/Only the developer/);
    await expect(s.merge(member, 'b'.repeat(40))).rejects.toThrow(/changed since you looked/);
    gh.check = 'failure';
    await expect(s.merge(member)).rejects.toThrow(/Checks are failing/);
    expect(gh.calls.some((c) => c.startsWith('PUT'))).toBe(false);

    gh.check = 'success';
    await s.merge(member);
    expect((await s.run()).pr).toMatchObject({ state: 'merged' });
    const issue = (await s.root.collection('issues').doc(s.issue.id).get()).data()!;
    expect(issue).toMatchObject({ statusCategory: 'completed', lastVia: 'agent' });
  });

  it('merges when a person puts the task in Done, deletes the branch and has the PC remove the worktree', async () => {
    const s = await ready();
    await connect();
    await s.raise(member);
    const before = { statusCategory: 'started' };
    await mergeOnDone(s.ws, s.issue.id, before, { statusCategory: 'completed', lastVia: 'agent' });
    expect(gh.calls.some((c) => c.startsWith('PUT'))).toBe(false);
    await mergeOnDone(s.ws, s.issue.id, before, { statusCategory: 'completed', lastVia: 'web' });
    expect((await s.run()).pr).toMatchObject({ state: 'merged' });
    expect(gh.calls).toContain(`DELETE /repos/acme/web/git/refs/heads/${(await s.run()).branch}`);
    expect((await s.run()).cleanupWorktree).toBe(true);
    const hb = await runner<{ cleanup: string[] }>(s.token, 'heartbeat', { runnerVersion: '0.1.0', hostname: 'pc', platform: 'win32', agents: ['claude'] });
    expect(hb.cleanup).toEqual([s.runId]);
    expect((await s.run()).cleanupWorktree).toBe(false);
  });

  it('follows a merge made on GitHub when refreshed', async () => {
    const s = await ready();
    await connect();
    await s.raise(member);
    gh.pr!.merged = true;
    await act(member, { action: 'refreshPr', workspaceId: s.ws, runId: s.runId });
    expect((await s.run()).pr).toMatchObject({ state: 'merged' });
  });

  it('sends the branch back to the agent to move it to another base', async () => {
    const s = await ready();
    const next = await act<AgentRun>(member, { action: 'followUpRun', workspaceId: s.ws, runId: s.runId, kind: 'rebase', base: 'release' });
    const first = await s.run();
    expect(next).toMatchObject({ branch: first.branch, baseBranch: 'release', followUp: 'rebase', status: 'queued' });
    const claim = await runner<ClaimedRun>(s.token, 'claim');
    expect(claim.run.followUp).toBe('rebase');
    expect(claim.prompt).toContain('Rebase it onto `origin/release`');
  });
});

describe('agent chat', () => {
  it('shows what the agent says, lets only its developer or an admin reply, and hands the reply over once', async () => {
    const s = await setup();
    await s.autoStart('auto');
    await s.assign('Fix the login redirect', DESCRIPTION);
    const claim = await runner<ClaimedRun>(s.token, 'claim');
    const runId = claim.run.id;
    const run = async () => (await runsCol(s.ws).doc(runId).get()).data() as AgentRun;
    const send = (actor: Actor) => act(actor, { action: 'sendMessage', workspaceId: s.ws, runId, text: 'The settings page' });

    await runner(s.token, `runs/${runId}/report`, { status: 'running' });
    await expect(send(member)).rejects.toThrow(/does not take replies/);
    await runner(s.token, `runs/${runId}/messages`, { messages: [{ role: 'agent', text: 'QUESTION: which page?' }], chat: true });
    await runner(s.token, `runs/${runId}/messages`, { messages: [], waiting: true });
    expect(await run()).toMatchObject({ chat: true, waiting: true, messageCount: 1 });
    expect((await s.notes()).join()).toContain('has a question');

    await expect(send(other)).rejects.toThrow(/Only the developer/);
    await send(member);
    expect(await run()).toMatchObject({ waiting: false, pendingInput: true });
    expect((await runner<{ inputs: string[] }>(s.token, 'heartbeat', { runnerVersion: '0.1.0', hostname: 'pc', platform: 'win32', agents: ['claude'] })).inputs).toEqual([runId]);
    expect(await runner(s.token, `runs/${runId}/input`)).toEqual({ text: 'The settings page' });
    expect(await runner(s.token, `runs/${runId}/input`)).toEqual({ text: null });

    // After review a reply puts the same run back to work.
    await runner(s.token, `runs/${runId}/report`, { status: 'review' });
    await send(owner);
    await runner(s.token, `runs/${runId}/report`, { status: 'running' });
    expect((await s.brief((await run()).issueId))?.activeRunId).toBe(runId);
  });
});

describe('a task moved to In progress', () => {
  it('goes to the agent with its files, raises the pull request into the chosen branch and ends in Done once merged', async () => {
    const s = await setup([]);
    await connectGithub('gho_test');
    await act(member, { action: 'setProjectCode', workspaceId: s.ws, teamId: s.teamId, repoUrl: 'https://github.com/acme/web', defaultBranch: 'release' });
    expect(await act(member, { action: 'repoBranches', workspaceId: s.ws, repoUrl: 'https://github.com/acme/web' })).toMatchObject({ branches: ['main', 'release'] });

    // A short title and no description: moving it is enough, there is no checklist to fill in first.
    const issue = await createIssue(member, s.ws, { teamId: s.teamId, title: 'Fix it', assigneeIds: [member.uid] });
    await bucket.file(`workspaces/${s.ws}/issues/${issue.id}/attachments/a1/shot.png`).save(Buffer.from('png'));
    await s.root.collection('issues').doc(issue.id).collection('attachments').doc('a1').set({ state: 'ready', fileName: 'shot.png' });

    await act(member, { action: 'startTask', workspaceId: s.ws, issueId: issue.id });
    await beat(s.token);
    const claim = await runner<ClaimedRun>(s.token, 'claim');
    expect(claim.run).toMatchObject({ baseBranch: 'release', autoPr: true });
    expect(claim.attachments).toEqual([{ name: 'shot.png', path: expect.any(String) }]);

    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'running', message: 'go' });
    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'review', summary: 'Fixed the redirect.' });
    expect(gh.pr).toMatchObject({ base: 'release', head: claim.run.branch });
    const [run] = await s.runs();
    expect(run).toMatchObject({ status: 'review', pr: { number: 5, state: 'open' } });
    const statusName = async () => {
      const id = (await s.root.collection('issues').doc(issue.id).get()).get('statusId') as string;
      return (await s.root.collection('statuses').doc(id).get()).get('name') as string;
    };
    expect(await statusName()).toBe('In Review');

    await act(member, { action: 'mergePr', workspaceId: s.ws, runId: run!.id, method: 'squash', headSha: SHA });
    expect(await statusName()).toBe('Done');
    const comments = (await s.root.collection('issues').doc(issue.id).collection('comments').get()).docs.map((d) => d.get('body') as string).join('\n');
    expect(comments).toContain('**Ready for review**');
    expect(comments).toMatch(/\*\*Done\*\*[\s\S]*Fixed the redirect\./);

    // The build of the merge commit fails: the task comes back out of Done.
    gh.check = 'failure';
    await sweepMergedBuilds(500);
    expect(await statusName()).toBe('Backlog');
    expect(((await s.runs())[0] as AgentRun).pr).toMatchObject({ state: 'merged', build: 'failing' });
  });

  it('keeps the task out of In Review while the PR checks run, and moves it once they pass', async () => {
    const s = await setup([]);
    await connectGithub('gho_test');
    await act(member, { action: 'setProjectCode', workspaceId: s.ws, teamId: s.teamId, repoUrl: 'https://github.com/acme/web', defaultBranch: 'release' });
    gh.check = 'pending';
    const issue = await createIssue(member, s.ws, { teamId: s.teamId, title: 'Fix it', assigneeIds: [member.uid] });
    await act(member, { action: 'startTask', workspaceId: s.ws, issueId: issue.id });
    await beat(s.token);
    const claim = await runner<ClaimedRun>(s.token, 'claim');
    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'running', message: 'go' });
    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'review', summary: 'Done.' });
    const statusName = async () => {
      const id = (await s.root.collection('issues').doc(issue.id).get()).get('statusId') as string;
      return (await s.root.collection('statuses').doc(id).get()).get('name') as string;
    };
    expect(((await s.runs())[0] as AgentRun).pr).toMatchObject({ state: 'open', checks: 'pending' });
    expect(await statusName()).not.toBe('In Review');
    // Failing tests send it to the Backlog; the periodic look brings it back once they pass.
    gh.check = 'failure';
    await sweepOpenPrs(500);
    expect(await statusName()).toBe('Blocked');
    gh.check = 'success';
    await sweepOpenPrs(500);
    expect(await statusName()).toBe('In Review');
  });

  it.each([
    ['GitHub still blocks the merge', 'success', 'blocked'],
    ['GitHub has not listed any check yet', 'none', 'clean'],
  ])('keeps the task out of In Review while %s', async (_why, check, mergeable) => {
    const s = await setup([]);
    await connectGithub('gho_test');
    await act(member, { action: 'setProjectCode', workspaceId: s.ws, teamId: s.teamId, repoUrl: 'https://github.com/acme/web', defaultBranch: 'release' });
    gh.check = check;
    gh.mergeable = mergeable;
    const issue = await createIssue(member, s.ws, { teamId: s.teamId, title: 'Fix it', assigneeIds: [member.uid] });
    await act(member, { action: 'startTask', workspaceId: s.ws, issueId: issue.id });
    await beat(s.token);
    const claim = await runner<ClaimedRun>(s.token, 'claim');
    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'running', message: 'go' });
    await runner(s.token, `runs/${claim.run.id}/report`, { status: 'review', summary: 'Done.' });
    const statusName = async () => {
      const id = (await s.root.collection('issues').doc(issue.id).get()).get('statusId') as string;
      return (await s.root.collection('statuses').doc(id).get()).get('name') as string;
    };
    await sweepOpenPrs(500);
    expect(await statusName()).not.toBe('In Review');

    // GitHub lets it merge; with no checks at all, that counts once the commit is old enough.
    gh.mergeable = 'clean';
    await runsCol(s.ws).doc(claim.run.id).update({ 'pr.headSeenAt': Date.now() - CHECKS_SETTLE_MS });
    await sweepOpenPrs(500);
    expect(await statusName()).toBe('In Review');
  });

  it('goes back to where it was when the run is canceled', async () => {
    const s = await setup();
    const statuses = (await s.root.collection('statuses').get()).docs;
    const named = (name: string) => statuses.find((d) => d.get('name') === name)!.id;
    const issue = await createIssue(member, s.ws, { teamId: s.teamId, title: 'Stop this one', assigneeIds: [member.uid] });
    const task = s.root.collection('issues').doc(issue.id);
    const before = (await task.get()).get('statusId') as string;
    await task.update({ statusId: named('In Progress'), statusCategory: 'started' });
    const run = await act<AgentRun>(member, { action: 'startTask', workspaceId: s.ws, issueId: issue.id, fromStatusId: before });
    await act(member, { action: 'cancelRun', workspaceId: s.ws, runId: run.id });
    expect((await task.get()).get('statusId')).toBe(before);
  });
});
