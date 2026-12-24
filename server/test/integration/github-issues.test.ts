import { randomUUID } from 'node:crypto';
import type { Issue } from '@brainiac/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { connectGithub, setGithubCliForTests } from '../../src/github/connect.js';
import { publicHttps, setGithubHttpForTests, type HttpRequest, type HttpResponse } from '../../src/github/http.js';
import { sweepGithubIssues, syncBrainiacStatusToGithub, syncWorkspaceGithubIssues } from '../../src/github/issues.js';
import { agentAction } from '../../src/services/agents.js';
import { updateIssue } from '../../src/services/issues.js';
import { createWorkspace } from '../../src/services/workspaces.js';

let owner: Actor;

interface MockGhIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  state: 'open' | 'closed';
  state_reason?: 'completed' | 'not_planned' | 'reopened' | null;
  user?: { login: string };
  labels?: { name: string }[];
  pull_request?: { url: string };
  updated_at: string;
}

let remoteIssues: MockGhIssue[] = [];
const patchedCalls: { url: string; body: Record<string, unknown> }[] = [];

const ok = (body: unknown, status = 200): HttpResponse => ({
  status,
  headers: { 'content-type': 'application/json' },
  text: JSON.stringify(body),
});

beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  const o = await auth.createUser({ email: `gh-issues-${suffix}@example.test` });
  owner = { uid: o.uid, email: o.email!, via: 'web' };

  setGithubCliForTests(
    async () => 'test-gh-token',
    async () => ({ code: 'ABCD-1234', url: 'https://github.com/login/device' }),
  );
  setGithubHttpForTests(async (req: HttpRequest) => {
    if (req.url === 'https://api.github.com/user') return ok({ login: 'vrushal' });
    if (req.url === 'https://api.github.com/repos/acme/app') return ok({ full_name: 'acme/app', default_branch: 'main' });
    if (req.url.startsWith('https://api.github.com/repos/acme/app/issues?') && req.method === 'GET') {
      return ok(remoteIssues);
    }
    if (/^https:\/\/api\.github\.com\/repos\/acme\/app\/issues\/\d+$/.test(req.url) && req.method === 'PATCH') {
      const body = JSON.parse(req.body ?? '{}') as Record<string, unknown>;
      patchedCalls.push({ url: req.url, body });
      return ok({ state: body.state, state_reason: body.state_reason ?? null, updated_at: new Date().toISOString() });
    }
    return ok({ message: `Unhandled ${req.method} ${req.url}` }, 404);
  });
  await connectGithub();
});

afterAll(() => {
  setGithubHttpForTests(publicHttps);
});

async function setup() {
  const { workspaceId: ws, teamId } = await createWorkspace(owner, {
    name: 'GitHub Issue Sync',
    slug: `gh-${randomUUID().slice(0, 10)}`,
    kind: 'organization',
  });
  const { repoId } = await agentAction(owner, {
    action: 'createRepo',
    workspaceId: ws,
    repo: {
      name: 'App',
      repoUrl: 'https://github.com/acme/app',
      teamIds: [teamId],
      githubIssueSync: { enabled: true, statusMap: {} },
    },
  }) as { repoId: string };
  const statuses = (await db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', teamId).limit(50).get()).docs;
  const statusId = (name: string) => statuses.find((d) => d.get('name') === name)!.id;
  const listIssues = async () =>
    (await db.collection(`workspaces/${ws}/issues`).where('teamId', '==', teamId).limit(50).get()).docs
      .map((d) => ({ ...(d.data() as Issue), id: d.id }));
  return { ws, teamId, repoId, statusId, listIssues };
}

describe('GitHub Issues live sync', () => {
  it('imports issues with mapped statuses, filters out PRs, and is idempotent', async () => {
    const { ws, teamId, statusId, listIssues } = await setup();
    remoteIssues = [
      {
        number: 10,
        title: 'Fix login crash',
        body: 'Steps to reproduce...',
        html_url: 'https://github.com/acme/app/issues/10',
        state: 'open',
        user: { login: 'alice' },
        labels: [{ name: 'bug' }],
        updated_at: '2026-12-19T10:00:00Z',
      },
      {
        number: 11,
        title: 'Build dark mode',
        body: 'In progress work',
        html_url: 'https://github.com/acme/app/issues/11',
        state: 'open',
        user: { login: 'bob' },
        labels: [{ name: 'in-progress' }],
        updated_at: '2026-12-19T10:01:00Z',
      },
      {
        number: 12,
        title: 'Already shipped',
        body: 'Done!',
        html_url: 'https://github.com/acme/app/issues/12',
        state: 'closed',
        state_reason: 'completed',
        user: { login: 'alice' },
        labels: [],
        updated_at: '2026-12-19T10:02:00Z',
      },
      {
        number: 13,
        title: 'Not doing this',
        body: '',
        html_url: 'https://github.com/acme/app/issues/13',
        state: 'closed',
        state_reason: 'not_planned',
        user: { login: 'alice' },
        labels: [],
        updated_at: '2026-12-19T10:03:00Z',
      },
      {
        number: 14,
        title: 'Some PR that must be ignored',
        body: '',
        html_url: 'https://github.com/acme/app/pull/14',
        state: 'open',
        pull_request: { url: 'https://api.github.com/repos/acme/app/pulls/14' },
        updated_at: '2026-12-19T10:04:00Z',
      },
    ];

    const first = await syncWorkspaceGithubIssues(ws, owner.uid, teamId);
    expect(first.created).toBe(4);
    expect(first.updated).toBe(0);

    const issues = await listIssues();
    expect(issues).toHaveLength(4);

    const byNum = new Map(issues.map((i) => [i.githubIssue!.number, i]));
    expect(byNum.get(10)?.statusId).toBe(statusId('Todo'));
    expect(byNum.get(10)?.type).toBe('bug');
    expect(byNum.get(10)?.githubIssue?.url).toBe('https://github.com/acme/app/issues/10');
    expect(byNum.get(11)?.statusId).toBe(statusId('In Progress'));
    expect(byNum.get(12)?.statusId).toBe(statusId('Done'));
    expect(byNum.get(13)?.statusId).toBe(statusId('Canceled'));

    // Second sync without remote changes should not duplicate or overwrite local status edits.
    await updateIssue(owner, ws, byNum.get(10)!.id, { statusId: statusId('In Progress') });
    const second = await syncWorkspaceGithubIssues(ws, owner.uid, teamId);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);

    const afterSecond = await listIssues();
    expect(afterSecond).toHaveLength(4);
    expect(afterSecond.find((i) => i.githubIssue?.number === 10)?.statusId).toBe(statusId('In Progress'));

    // When the issue is closed on GitHub, syncing updates its status to Done.
    remoteIssues[0] = {
      ...remoteIssues[0]!,
      title: 'Fix login crash (resolved)',
      state: 'closed',
      state_reason: 'completed',
      updated_at: '2026-12-19T11:00:00Z',
    };
    const third = await syncWorkspaceGithubIssues(ws, owner.uid, teamId);
    expect(third.updated).toBe(1);
    const updated10 = (await listIssues()).find((i) => i.githubIssue?.number === 10)!;
    expect(updated10.title).toBe('Fix login crash (resolved)');
    expect(updated10.statusId).toBe(statusId('Done'));
    expect(updated10.githubIssue?.state).toBe('closed');
  });

  it('respects custom status mapping and syncs Brainiac status changes back to GitHub', async () => {
    const { ws, teamId, repoId, statusId, listIssues } = await setup();
    await agentAction(owner, {
      action: 'updateRepo',
      workspaceId: ws,
      repoId,
      patch: {
        githubIssueSync: {
          enabled: true,
          statusMap: { openStatusId: statusId('Backlog') },
        },
      },
    });
    remoteIssues = [
      {
        number: 20,
        title: 'Custom mapped issue',
        body: 'Body text',
        html_url: 'https://github.com/acme/app/issues/20',
        state: 'open',
        updated_at: '2026-12-19T12:00:00Z',
      },
    ];

    await syncWorkspaceGithubIssues(ws, owner.uid, teamId);
    const issue = (await listIssues())[0]!;
    expect(issue.statusId).toBe(statusId('Backlog'));

    // Move task to Done in Brainiac -> pushes closed/completed to GitHub.
    patchedCalls.length = 0;
    const before = { ...issue };
    const after = await updateIssue(owner, ws, issue.id, { statusId: statusId('Done') });
    await syncBrainiacStatusToGithub(ws, issue.id, before, { ...after, lastVia: 'web', lastActorId: owner.uid });

    expect(patchedCalls).toHaveLength(1);
    expect(patchedCalls[0]).toEqual({
      url: 'https://api.github.com/repos/acme/app/issues/20',
      body: { state: 'closed', state_reason: 'completed' },
    });
  });

  it('skips repos with githubIssueSync.enabled = false and sweeps enabled repos', async () => {
    const { ws, teamId, repoId, listIssues } = await setup();
    remoteIssues = [
      {
        number: 30,
        title: 'Sweep test issue',
        body: '',
        html_url: 'https://github.com/acme/app/issues/30',
        state: 'open',
        updated_at: '2026-12-19T13:00:00Z',
      },
    ];
    await agentAction(owner, {
      action: 'updateRepo',
      workspaceId: ws,
      repoId,
      patch: { githubIssueSync: { enabled: false, statusMap: {} } },
    });
    const skipped = await syncWorkspaceGithubIssues(ws, owner.uid, teamId);
    expect(skipped.created).toBe(0);
    expect(await listIssues()).toHaveLength(0);

    await agentAction(owner, {
      action: 'updateRepo',
      workspaceId: ws,
      repoId,
      patch: { githubIssueSync: { enabled: true, statusMap: {} } },
    });
    const swept = await sweepGithubIssues();
    expect(swept.created).toBeGreaterThanOrEqual(1);
    expect((await listIssues()).some((i) => i.githubIssue?.number === 30)).toBe(true);
  });
});
