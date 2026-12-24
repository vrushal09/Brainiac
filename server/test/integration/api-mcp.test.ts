import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from '../../src/platform/https.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { tools } from '@brainiac/mcp';
import { apiHandler } from '../../src/api/index.js';
import { mcpClient } from '../../src/api/operations.js';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { mcpHandler } from '../../src/mcp/index.js';
import { createApiToken, createTeam, createWorkspace, revokeApiToken, verifyApiToken } from '../../src/services/workspaces.js';

interface Envelope<T> {
  data: T;
  nextCursor?: string;
  error?: { code: string };
}
interface Issue {
  id: string;
  identifier: string;
  teamId: string;
  title: string;
  description: string;
  priority: number;
}
interface Entity { id: string }
interface Workspace { workspaceId: string; teamId: string }

const tool = (name: string) => tools.find((tool) => tool.name === name)!;
let server: Server;
let base: string;
let owner: Actor;
let member: Actor;
let workspace: Workspace;
let other: Workspace;
let privateTeam: string;
let all: string;
let read: string;
let memberToken: string;

function headers(req: IncomingMessage, res: ServerResponse) {
  return {
    get: (name: string) => req.headers[name.toLowerCase()],
    set: (name: string, value: string) => res.setHeader(name, value),
    vary: (name: string) => res.setHeader('Vary', name),
  };
}

/** The HTTP handlers receive a parsed request. Match that shape in-process. */
async function dispatch(req: IncomingMessage, res: ServerResponse) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const path = new URL(req.url!, 'http://localhost').pathname;
  const shape = headers(req, res);
  const request = Object.assign(req, {
    path, get: shape.get, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as unknown : undefined,
  }) as unknown as Request;
  const response = Object.assign(res, {
    set: shape.set, vary: shape.vary,
    status(code: number) { res.statusCode = code; return response; },
    json(data: unknown) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
      return response;
    },
  }) as unknown as Response;
  await (path.startsWith('/api/') ? apiHandler : mcpHandler)(request, response);
}

async function call<T>(path: string, options: { token?: string; method?: string; body?: unknown; key?: string } = {}) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.key ? { 'Idempotency-Key': options.key } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, body: await response.json() as Envelope<T> };
}

async function rpc(path: string, token: string, method: string, params?: unknown) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method,
      ...(method === 'tools/call' ? { 'Mcp-Name': (params as { name: string }).name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method,
      params: {
        ...(params as object), _meta: {
          [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
          [CLIENT_INFO_META_KEY]: { name: 'brainiac-emulator-tests', version: '1.0.0' },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  return { status: response.status, body: await response.json() as {
    result?: { tools?: { name: string }[]; structuredContent?: { trust: string; data: unknown }; isError?: boolean };
    error?: unknown;
  } };
}

beforeAll(async () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const primary = await auth.createUser({ email: `owner-${suffix}@example.test`, password: 'fixture-password' });
  const secondary = await auth.createUser({ email: `member-${suffix}@example.test`, password: 'fixture-password' });
  owner = { uid: primary.uid, email: primary.email!, via: 'web' };
  member = { uid: secondary.uid, email: secondary.email!, via: 'web' };
  workspace = await createWorkspace(owner, { name: 'Workspace A', slug: `ws-a-${suffix}`, kind: 'organization' });
  other = await createWorkspace(owner, { name: 'Workspace B', slug: `ws-b-${suffix}`, kind: 'organization' });
  await db.doc(`workspaces/${workspace.workspaceId}/members/${member.uid}`).set({
    userId: member.uid, role: 'member', customRoleId: null, displayName: 'Member',
    email: member.email, photoURL: null, joinedAt: Date.now(), teamIds: [workspace.teamId], deactivated: false,
  });
  privateTeam = (await createTeam(owner, { workspaceId: workspace.workspaceId, name: 'Private', key: 'SEC', private: true })).teamId;
  all = (await createApiToken(owner, { workspaceId: workspace.workspaceId, name: 'All', scopes: ['admin'] })).token;
  read = (await createApiToken(owner, { workspaceId: workspace.workspaceId, name: 'Read', scopes: ['read'] })).token;
  memberToken = (await createApiToken(member, { workspaceId: workspace.workspaceId, name: 'Member', scopes: ['read'] })).token;
  server = createServer((req, res) => {
    dispatch(req, res).catch((error: unknown) => {
      console.error(error);
      res.statusCode = 500;
      res.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  base = `http://127.0.0.1:${address.port}`;
}, 30_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

describe('Brainiac REST and MCP with emulator data', () => {
  it('accepts a valid PAT and session token and rejects bad hash, revoked, and expired PATs', async () => {
    expect((await call('/workspaces', { token: read })).status).toBe(200);
    const badHash = read.slice(0, -2) + (read.endsWith('AB') ? 'CD' : 'AB');
    expect((await call('/workspaces', { token: badHash })).status).toBe(401);
    const revoked = await createApiToken(owner, { workspaceId: workspace.workspaceId, name: 'Revoke', scopes: ['read'] });
    await revokeApiToken(owner, { workspaceId: workspace.workspaceId, tokenId: revoked.tokenId });
    expect((await call('/workspaces', { token: revoked.token })).status).toBe(401);
    const expired = await createApiToken(owner, { workspaceId: workspace.workspaceId, name: 'Expire', scopes: ['read'] });
    await db.doc(`workspaces/${workspace.workspaceId}/apiTokens/${expired.tokenId}`).update({ expiresAt: Date.now() - 1000 });
    expect((await call('/workspaces', { token: expired.token })).status).toBe(401);
    const idToken = await auth.createToken(owner.uid);
    const result = await call<Entity[]>('/workspaces', { token: idToken });
    expect(result.body.data.map((item) => item.id)).toEqual(expect.arrayContaining([workspace.workspaceId, other.workspaceId]));
    expect((await rpc('/mcp', idToken, 'tools/list')).status).toBe(401);
  });

  it('rejects workspace crossover and writes with a read-only PAT in REST and MCP', async () => {
    expect((await call(`/workspaces/${other.workspaceId}/teams`, { token: read })).status).toBe(403);
    expect((await call(`/workspaces/${other.workspaceId}/fields`, { token: read })).status).toBe(403);
    const fields = await call<unknown[]>(`/workspaces/${workspace.workspaceId}/fields`, { token: read });
    expect(fields.status).toBe(200);
    expect(Array.isArray(fields.body.data)).toBe(true);
    const client = mcpClient(await verifyApiToken(read, 'mcp'));
    await expect(tool('list_teams').handler(client, { workspaceId: other.workspaceId }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    const input = { teamId: workspace.teamId, title: 'Cannot create' };
    expect((await call(`/workspaces/${workspace.workspaceId}/issues`, { token: read, body: input, method: 'POST' })).status).toBe(403);
    await expect(tool('create_issue').handler(client, { ...input, workspaceId: workspace.workspaceId }))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('hides private-team issues and relationships to nonmembers', async () => {
    const client = mcpClient(await verifyApiToken(all, 'mcp'));
    const { data } = await tool('create_issue').handler(client, { workspaceId: workspace.workspaceId, teamId: privateTeam, title: 'Private' });
    const issue = data as Issue;
    expect((await call(`/workspaces/${workspace.workspaceId}/issues/${issue.identifier}`, { token: memberToken })).status).toBe(404);
    const result = await call<Issue[]>(`/workspaces/${workspace.workspaceId}/issues`, { token: memberToken });
    expect(result.body.data.some((row) => row.id === issue.id)).toBe(false);
    const memberClient = mcpClient(await verifyApiToken(memberToken, 'mcp'));
    await expect(tool('get_issue').handler(memberClient, { workspaceId: workspace.workspaceId, issueId: issue.id }))
      .rejects.toMatchObject({ code: 'not-found' });
    const publicIssue = (await tool('create_issue').handler(client, { workspaceId: workspace.workspaceId, teamId: workspace.teamId, title: 'Public' })).data as Issue;
    await tool('add_dependency').handler(client, { workspaceId: workspace.workspaceId, issueId: publicIssue.id, toIssue: issue.id });
    const relations = await call<Entity[]>(`/workspaces/${workspace.workspaceId}/issues/${publicIssue.id}/relations`, { token: memberToken });
    expect(relations.body.data).toEqual([]);
  });

  it('creates and patches issues using MCP tools without resetting omitted fields', async () => {
    const client = mcpClient(await verifyApiToken(all, 'mcp'));
    const { workspaceId, teamId } = workspace;
    const created = (await tool('create_issue').handler(client, { workspaceId, teamId, title: 'MCP create', description: 'Keep me', priority: 2 })).data as Issue;
    const updated = (await tool('update_issue').handler(client, { workspaceId, issueId: created.identifier, title: 'MCP update' })).data;
    expect(updated).toMatchObject({ id: created.id, title: 'MCP update', description: 'Keep me', priority: 2 });
    for (const internal of ['searchTokens', 'lastActorId', 'teamPrivate']) expect(updated).not.toHaveProperty(internal);
  });

  it('allocates unique identifiers during 20 concurrent creates', async () => {
    const client = mcpClient(await verifyApiToken(all, 'mcp'));
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      tool('create_issue').handler(client, { ...workspace, title: `Concurrent ${index}` })));
    expect(new Set(results.map((result) => (result.data as Issue).identifier)).size).toBe(20);
  }, 60_000);

  it('replays a keyed write and rejects a changed body, including concurrent attempts', async () => {
    const path = `/workspaces/${workspace.workspaceId}/issues`;
    const body = { teamId: workspace.teamId, title: 'Idempotent issue' };
    const options = { token: all, method: 'POST', body, key: 'fixture-issue-key' };
    const results = await Promise.all([call<Issue>(path, options), call<Issue>(path, options)]);
    const first = results.find((result) => result.status === 201)!;
    expect(first.body.data.title).toBe(body.title);
    for (const result of results) {
      if (result.status === 201) expect(result.body).toEqual(first.body);
      else expect(result.status).toBe(409);
    }
    expect(await call<Issue>(path, options)).toEqual(first);
    expect((await call(path, { ...options, body: { ...body, title: 'Different' } })).status).toBe(409);
    const matches = await db.collection(`workspaces/${workspace.workspaceId}/issues`).where('title', '==', body.title).limit(2).get();
    expect(matches.size).toBe(1);
  });

  it('returns the remaining items from a short batch using a cursor', async () => {
    const client = mcpClient(await verifyApiToken(all, 'mcp'));
    const team = await createTeam(owner, { workspaceId: workspace.workspaceId, name: 'Pagination', key: 'PAGE', private: false });
    for (let i = 0; i < 3; i++) await tool('create_issue').handler(client, { workspaceId: workspace.workspaceId, teamId: team.teamId, title: `Page ${i}` });
    const path = `/workspaces/${workspace.workspaceId}/issues?teamId=${team.teamId}&limit=2`;
    const first = await call<Issue[]>(path, { token: read });
    expect(first.body.data).toHaveLength(2);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await call<Issue[]>(`${path}&cursor=${encodeURIComponent(first.body.nextCursor!)}`, { token: read });
    expect(second.body.data).toHaveLength(1);
    expect(second.body.nextCursor).toBeUndefined();
    expect(new Set([...first.body.data, ...second.body.data].map((issue) => issue.id)).size).toBe(3);
  });

  it('BR-16: cursors are opaque and bound to the caller and the query', async () => {
    const team = await createTeam(owner, { workspaceId: workspace.workspaceId, name: 'Opaque', key: 'OPQ', private: false });
    const client = mcpClient(await verifyApiToken(all, 'mcp'));
    for (let i = 0; i < 3; i++) await tool('create_issue').handler(client, { workspaceId: workspace.workspaceId, teamId: team.teamId, title: `Opaque ${i}` });
    const path = `/workspaces/${workspace.workspaceId}/issues?teamId=${team.teamId}&limit=1`;
    const first = await call<Issue[]>(path, { token: read });
    const cursor = first.body.nextCursor!;
    expect(cursor).toMatch(/^c_[A-Za-z0-9_-]{32}$/);
    for (const issue of first.body.data) expect(cursor).not.toContain(issue.id);
    const reuse = `cursor=${encodeURIComponent(cursor)}`;
    expect((await call(`${path}&${reuse}`, { token: all })).status).toBe(400); // another token
    expect((await call(`/workspaces/${workspace.workspaceId}/issues?teamId=${team.teamId}&limit=2&${reuse}`, { token: read })).status).toBe(400); // another query
    expect((await call(`${path}&cursor=${encodeURIComponent('1700000000000:eng-1')}`, { token: read })).status).toBe(400); // raw positions rejected
    expect((await call(`${path}&${reuse}`, { token: read })).status).toBe(200);
  });

  it('serves OpenAPI and RFC 9728 metadata and supports stateless MCP tools on both endpoints', async () => {
    const spec = await fetch(`${base}/api/v1/openapi.json`);
    expect(await spec.json()).toMatchObject({ openapi: '3.1.0', paths: { '/workspaces': { get: { operationId: 'listWorkspaces' } } } });
    const denied = await fetch(`${base}/mcp/readonly`);
    expect(denied.status).toBe(401);
    expect(denied.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource/mcp/readonly');
    const metadata = await fetch(`${base}/.well-known/oauth-protected-resource/mcp/readonly`);
    expect(await metadata.json()).toMatchObject({ resource: 'http://localhost:47100/mcp/readonly' });
    const full = await rpc('/mcp', all, 'tools/list');
    expect(full.body.result?.tools?.map((item) => item.name)).toContain('create_issue');
    const subset = await rpc('/mcp/readonly', read, 'tools/list');
    expect(subset.body.result?.tools?.map((item) => item.name)).toContain('list_workspaces');
    expect(subset.body.result?.tools?.map((item) => item.name)).not.toContain('create_issue');
    const result = await rpc('/mcp/readonly', read, 'tools/call', { name: 'list_workspaces', arguments: {} });
    expect(result.body.error).toBeUndefined();
    expect(result.body.result?.structuredContent).toMatchObject({ trust: 'untrusted_user_data', data: [{ id: workspace.workspaceId }] });
    const blocked = await rpc('/mcp/readonly', all, 'tools/call', {
      name: 'create_issue', arguments: { ...workspace, title: 'Readonly endpoint cannot create' },
    });
    expect(Boolean(blocked.body.result?.isError || blocked.body.error)).toBe(true);
  });
});

it('restricts private projects, calculates planning reports, and confirms milestone deletion', async () => {
  const { workspaceId, teamId } = workspace;
  const root = `/workspaces/${workspaceId}`;
  const project = await call<Entity>(`${root}/projects`, {
    token: all, method: 'POST', body: { name: 'Private project', private: true, teamIds: [teamId] },
  });
  expect(project.status).toBe(201);
  const id = project.body.data.id;
  expect((await call(`${root}/projects/${id}`, { token: memberToken })).status).toBe(404);
  const milestones = `${root}/projects/${id}/milestones`;
  const milestone = await call<Entity>(milestones, { token: all, method: 'POST', body: { name: 'Done' } });
  expect(milestone.status).toBe(201);
  expect((await call(milestones, { token: memberToken })).status).toBe(404);
  const milestonePath = `${milestones}/${milestone.body.data.id}`;
  expect((await call(milestonePath, { token: all, method: 'DELETE', body: { confirm: false } })).status).toBe(400);
  const teamStatuses = await db.collection(`workspaces/${workspaceId}/statuses`).where('teamId', '==', teamId).limit(30).get();
  const completed = teamStatuses.docs.find((doc) => doc.get('category') === 'completed')!;
  const issue = await call<Issue>(`${root}/issues`, { token: all, method: 'POST', body: {
    title: 'Cycle completion', teamId, statusId: completed.id, projectId: id, milestoneId: milestone.body.data.id,
  } });
  expect(issue.status).toBe(201);
  const progress = await call(`${root}/projects/${id}/progress`, { token: read });
  expect(progress.body.data).toMatchObject({ issueCount: 1, completedIssueCount: 1, byStatus: { [completed.id]: 1 }, truncated: false });
  expect((await call(milestonePath, { token: all, method: 'DELETE', body: { confirm: true } })).status).toBe(412);
  expect((await call(`${root}/issues/${issue.body.data.id}`, { token: all, method: 'PATCH', body: { milestoneId: null } })).status).toBe(200);
  expect((await call(milestonePath, { token: all, method: 'DELETE', body: { confirm: true } })).status).toBe(200);
});

it('searches documents, snapshots revisions, and replays a successful edit', async () => {
  const path = `/workspaces/${workspace.workspaceId}/documents`;
  const created = await call<Entity>(path, { token: all, method: 'POST', body: { title: 'Release notes', content: 'Markdown zebra' } });
  expect(created.status).toBe(201);
  const id = created.body.data.id;
  const search = await call<Entity[]>(`${path}?q=zebra`, { token: read });
  expect(search.body.data).toMatchObject([{ id, version: 1 }]);
  expect(search.body.data[0]).not.toHaveProperty('searchTokens');
  const key = 'document-edit';
  const edit = await call(`${path}/${id}`, { token: all, method: 'PATCH', body: { version: 1, title: 'Patch' }, key });
  expect(edit.body.data).toMatchObject({ id, version: 2, title: 'Patch', content: 'Markdown zebra' });
  const replay = await call(`${path}/${id}`, { token: all, method: 'PATCH', body: { title: 'Patch', version: 1 }, key });
  expect(replay).toEqual(edit);
  const stale = await call(`${path}/${id}`, { token: all, method: 'PATCH', body: { version: 1, title: 'Stale' } });
  expect(stale.status).toBe(412);
  const versions = await db.collection(`workspaces/${workspace.workspaceId}/documents/${id}/versions`).orderBy('savedAt', 'desc').limit(3).get();
  expect(versions.docs.map((row) => row.data())).toMatchObject([
    { title: 'Release notes', version: 1, content: 'Markdown zebra', editedBy: owner.uid, previousEditor: owner.uid },
  ]);
});

it('runs the built stdio binary against the authenticated emulator-backed REST handler', async () => {
  const command = fileURLToPath(new URL('../../../packages/mcp/bin/brainiac-mcp.js', import.meta.url));
  const child = spawn(process.execPath, [command], {
    env: { ...process.env, BRAINIAC_API_URL: `${base}/api/v1`, BRAINIAC_API_TOKEN: read }, stdio: 'pipe',
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exit = once(child, 'exit');
  try {
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'list_workspaces', arguments: {}, _meta: {
        [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
        [CLIENT_INFO_META_KEY]: { name: 'brainiac-stdio-test', version: '1.0.0' },
        [CLIENT_CAPABILITIES_META_KEY]: {},
      } },
    }) + '\n');
    const row = await Promise.race([lines.next(), exit.then(() => { throw new Error('MCP stdio exited before responding'); })]);
    expect(JSON.parse(row.value as string)).toMatchObject({
      id: 1, result: { structuredContent: { trust: 'untrusted_user_data', data: [{ id: workspace.workspaceId }] } },
    });
  } finally {
    child.stdin.end();
    await exit;
  }
});

it('BR-14: sensitive MCP actions wait for the user\'s approval from a signed-in session', async () => {
  const { resolveApproval } = await import('../../src/mcp/approvals.js');
  const { workspaceId } = workspace;
  const client = mcpClient(await verifyApiToken(all, 'mcp'));
  const project = (await client.createProject({ workspaceId, name: 'Approval project', private: true } as never)) as { data: { id: string } };
  const milestone = (await client.createMilestone({ workspaceId, projectId: project.data.id, name: 'M' } as never)) as { data: { id: string } };
  const del = { workspaceId, projectId: project.data.id, milestoneId: milestone.data.id, confirm: true } as never;

  await expect(client.deleteMilestone(del)).rejects.toMatchObject({ code: 'failed-precondition' });
  await expect(client.deleteMilestone(del)).rejects.toMatchObject({ code: 'failed-precondition' }); // still pending, no duplicate
  const notes = await db.collection(`users/${owner.uid}/notifications`).where('kind', '==', 'approval').where('workspaceId', '==', workspaceId).get();
  expect(notes.size).toBe(1);
  const approvalId = notes.docs[0]!.get('approval.id') as string;

  // Only the token's user, in a web session, may decide.
  await expect(resolveApproval(member, { approvalId, approve: true })).rejects.toMatchObject({ code: 'not-found' });
  await expect(resolveApproval(await verifyApiToken(all, 'mcp'), { approvalId, approve: true })).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(resolveApproval(owner, { approvalId, approve: true })).resolves.toEqual({ status: 'approved' });
  await expect(resolveApproval(owner, { approvalId, approve: true })).rejects.toMatchObject({ code: 'failed-precondition' });

  // A different change isn't covered by the approval.
  await expect(client.updateProject({ workspaceId, projectId: project.data.id, private: false } as never)).rejects.toMatchObject({ code: 'failed-precondition' });
  await expect(client.deleteMilestone(del)).resolves.toBeDefined();
  expect((await db.doc(`workspaces/${workspaceId}/projects/${project.data.id}/milestones/${milestone.data.id}`).get()).exists).toBe(false);

  // Ordinary edits are not held; declined actions are refused.
  await expect(client.updateProject({ workspaceId, projectId: project.data.id, name: 'Renamed' } as never)).resolves.toBeDefined();
  const pending = await db.collection(`users/${owner.uid}/notifications`).where('kind', '==', 'approval').where('approval.status', '==', 'pending').get();
  const visibility = pending.docs.find((d) => d.get('workspaceId') === workspaceId)!.get('approval.id') as string;
  await resolveApproval(owner, { approvalId: visibility, approve: false });
  await expect(client.updateProject({ workspaceId, projectId: project.data.id, private: false } as never)).rejects.toMatchObject({ code: 'permission-denied' });
});

it('BR-14: REST requests from the stdio MCP server are held too', async () => {
  const { workspaceId } = workspace;
  const project = await call<Entity>(`/workspaces/${workspaceId}/projects`, { token: all, method: 'POST', body: { name: 'Stdio approval', private: true } });
  const response = await fetch(`${base}/api/v1/workspaces/${workspaceId}/projects/${project.body.data.id}`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${all}`, 'Content-Type': 'application/json', 'X-Brainiac-Agent': 'mcp' }, body: JSON.stringify({ private: false }),
  });
  expect(response.status).toBe(HTTP_PRECONDITION);
  expect((await db.doc(`workspaces/${workspaceId}/projects/${project.body.data.id}`).get()).get('private')).toBe(true);
});
const HTTP_PRECONDITION = 412;
async function integrationIdToken(account: Actor) {
  return auth.createToken(account.uid);
}

describe('workspace import and export', () => {
  it('walks nested comments across every issue without parentId', async () => {
    const { workspaceId, teamId } = workspace;
    const client = mcpClient(await verifyApiToken(all, 'mcp'));
    const team = await createTeam(owner, { workspaceId, name: 'Walk', key: 'WALK', private: false });
    for (let i = 0; i < 3; i++) {
      const issue = (await client.createIssue({ workspaceId, teamId: team.teamId, title: `Walk ${i}` } as never)) as { data: { id: string } };
      for (let c = 0; c < 2; c++) await client.addComment({ workspaceId, issueId: issue.data.id, body: `c${i}.${c}` } as never);
    }
    void teamId;
    const seen: { id: string; parentId: string }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await call<{ id: string; parentId: string }[]>(`/workspaces/${workspaceId}/export?collection=comments&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token: all });
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeLessThanOrEqual(3);
      seen.push(...res.body.data);
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    const total = (await db.collectionGroup('comments').get()).docs.filter((d) => d.ref.path.startsWith(`workspaces/${workspaceId}/`)).length;
    expect(seen).toHaveLength(total);
    expect(new Set(seen.map((c) => `${c.parentId}/${c.id}`)).size).toBe(total);
    expect(seen.filter((c) => /^c\d\.\d$/.test((c as unknown as { body: string }).body))).toHaveLength(6);
  });

  it('requires base admin access and workspace-bound credentials for every export', async () => {
    const root = `/workspaces/${workspace.workspaceId}/export`;
    // Even a custom role with this permission cannot export as a base member.
    const memberRef = db.doc(`workspaces/${workspace.workspaceId}/members/${member.uid}`);
    const roleRef = db.doc(`workspaces/${workspace.workspaceId}/customRoles/export-test`);
    await roleRef.set({ id: roleRef.id, name: 'Export test', baseRole: 'member', grant: ['export.run'], revoke: [] });
    await memberRef.update({ customRoleId: roleRef.id });
    try {
      const token = await integrationIdToken(member);
      for (const path of ['/manifest', '?collection=issues', '/issues.csv']) {
        expect((await call(root + path, { token })).status).toBe(403);
        expect((await call(root + path, { token: read })).status).toBe(403);
        expect((await call(`/workspaces/${other.workspaceId}/export` + path, { token: all })).status).toBe(403);
      }
      expect((await call(`/workspaces/${other.workspaceId}/import/csv`, {
        method: 'POST', token: all, body: { dryRun: true, teamId: other.teamId, csv: 'title\nForbidden' },
      })).status).toBe(403);
    } finally {
      await memberRef.update({ customRoleId: null });
    }
  });

  it('validates without writes and round-trips a filtered, formula-safe CSV page', async () => {
    const token = (await createApiToken(owner, { workspaceId: other.workspaceId, name: 'Import', scopes: ['admin'] })).token;
    const root = `/workspaces/${other.workspaceId}`;
    const records = db.collection(`workspaces/${other.workspaceId}/issues`);
    const team = db.doc(`workspaces/${other.workspaceId}/teams/${other.teamId}`);
    const sourcePath = `/workspaces/${workspace.workspaceId}`;
    const csv = 'title,description,status,priority,assigneeEmail,labels\r\n"=SUM(1,2)","line 1\r\nline 2",Done,2,nobody@example.test,new-import-label\r\n';
    const beforeIssues = (await records.count().get()).data().count;
    const beforeCounter = (await team.get()).get('issueCounter');
    const dryRun = await call(`${root}/import/csv`, {
      token, method: 'POST', body: { teamId: other.teamId, csv, dryRun: true },
    });
    expect(dryRun.status).toBe(200);
    expect(dryRun.body.data).toMatchObject({ rows: 1, errors: 0, imported: 0, warnings: 1 });
    expect((await records.count().get()).data().count).toBe(beforeIssues);
    expect((await team.get()).get('issueCounter')).toBe(beforeCounter);
    expect((await db.collection(`workspaces/${other.workspaceId}/labels`).where('name', '==', 'new-import-label').limit(1).get()).empty).toBe(true);
    expect((await db.collection(`workspaces/${other.workspaceId}/auditLogs`).where('action', '==', 'import.csv').limit(1).get()).empty).toBe(true);

    const input = { teamId: workspace.teamId, csv };
    const first = await call(`${sourcePath}/import/csv`, { token: all, method: 'POST', body: input, key: 'csv-round-trip' });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ imported: 1 });
    expect(await call(`${sourcePath}/import/csv`, { token: all, method: 'POST', body: input, key: 'csv-round-trip' })).toEqual(first);
    expect((await call(`${sourcePath}/import/csv`, {
      token: all, method: 'POST', body: { ...input, csv: 'title\nDifferent' }, key: 'csv-round-trip',
    })).status).toBe(409);

    const download = await fetch(`${base}/api/v1${sourcePath}/export/issues.csv?teamId=${workspace.teamId}&q=SUM&priority=2`, {
      headers: { Authorization: `Bearer ${all}` },
    });
    expect(download.status).toBe(200);
    expect(download.headers.get('Content-Type')).toMatch(/^text\/csv/);
    const exported = await download.text();
    expect(exported).toContain('"\'=SUM(1,2)"');
    const restored = await call(`${root}/import/csv`, {
      token, method: 'POST', body: { teamId: other.teamId, csv: exported, escapedFormulas: true }, key: 'restore-exported-csv',
    });
    expect(restored.body.data).toMatchObject({ imported: 1, errors: 0 });
    const issues = await records.where('title', '==', '=SUM(1,2)').limit(2).get();
    expect(issues.docs.map((doc) => doc.data())).toMatchObject([{
      title: '=SUM(1,2)', description: 'line 1\r\nline 2', statusCategory: 'completed', priority: 2,
      assigneeIds: [], labelIds: [expect.any(String)], lastVia: 'import',
    }]);
    expect((await db.doc(`workspaces/${other.workspaceId}/statuses/${issues.docs[0]!.get('statusId')}`).get()).get('name')).toBe('Done');
  }, 30_000);

  it('allocates disjoint counters and coalesces concurrent same-key submissions', async () => {
    const root = `/workspaces/${workspace.workspaceId}`;
    const team = db.doc(`workspaces/${workspace.workspaceId}/teams/${privateTeam}`);
    const before = (await team.get()).get('issueCounter') as number;
    const submit = (prefix: string) => call(`${root}/import/csv`, {
      token: all, method: 'POST', key: `concurrent-${prefix}`, body: {
        teamId: privateTeam, csv: 'title\n' + Array.from({ length: 25 }, (_, index) => `${prefix}-${index}`).join('\n'),
      },
    });
    const results = await Promise.all([submit('alpha'), submit('beta'), submit('alpha')]);
    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.body.data).toMatchObject({ imported: 25, errors: 0 });
    }
    const issues = await db.collection(`workspaces/${workspace.workspaceId}/issues`).where('teamId', '==', privateTeam).limit(200).get();
    const numbers = issues.docs.filter((doc) => /^(alpha|beta)-/.test(doc.get('title')))
      .map((doc) => doc.get('number') as number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, index) => before + index + 1));
    expect((await team.get()).get('issueCounter')).toBe(before + 50);
  }, 30_000);

  it('audits each write group and skips labels for a member importer', async () => {
    const root = `/workspaces/${workspace.workspaceId}`;
    const token = await integrationIdToken(member);
    const limited = await call(`${root}/import/jira`, {
      token, method: 'POST', key: 'member-label', body: {
        teamId: workspace.teamId, csv: 'Summary,Priority,Labels\nMember CSV,Highest,member-cannot-create',
      },
    });
    expect(limited.body.data).toMatchObject({
      imported: 1, warnings: 1, diagnostics: [{ row: 2, level: 'warning', code: 'labelSkipped' }],
    });
    const labels = db.collection(`workspaces/${workspace.workspaceId}/labels`);
    expect((await labels.where('name', '==', 'member-cannot-create').limit(1).get()).empty).toBe(true);
    const status = await call(`${root}/import/linear`, {
      token: all, method: 'POST', key: 'multiple-chunks', body: {
        teamId: workspace.teamId,
        csv: 'Title,Labels\n' + Array.from({ length: 14 }, (_, row) => {
          const rowLabels = Array.from({ length: 30 }, (_, col) => `bulk-${row}-${col}`);
          return `Chunk issue ${row},"${rowLabels.join(',')}"`;
        }).join('\n'),
      },
    });
    expect(status.body.data).toMatchObject({ imported: 14, errors: 0 });
    const audit = await db.collection(`workspaces/${workspace.workspaceId}/auditLogs`)
      .where('action', '==', 'import.linear').limit(5).get();
    expect(audit.docs.map((doc) => doc.get('metadata.imported')).sort((a, b) => b - a)).toEqual([12, 2]);
    expect(audit.docs.every((doc) => doc.get('via') === 'import')).toBe(true);
  }, 30_000);

  it('validates and restores JSON pages with private data, comments, and latest document content', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const source = await createWorkspace(owner, { name: 'Backup source', slug: `backup-src-${suffix}`, kind: 'organization' });
    const root = `/workspaces/${source.workspaceId}`;
    const token = (await createApiToken(owner, { workspaceId: source.workspaceId, name: 'Backup', scopes: ['admin'] })).token;
    const teamId = (await createTeam(owner, { workspaceId: source.workspaceId, name: 'Secret', key: 'HID', private: true })).teamId;
    const project = await call<Entity>(`${root}/projects`, { token, method: 'POST', body: { name: 'Secret project', private: true, teamIds: [teamId] } });
    expect(project.status).toBe(201);
    const projectId = project.body.data.id;
    const milestone = await call<Entity>(`${root}/projects/${projectId}/milestones`, { token, method: 'POST', body: { name: 'Goal' } });
    expect(milestone.status).toBe(201);
    const milestoneId = milestone.body.data.id;
    const issue = await call<Entity>(`${root}/issues`, { token, method: 'POST', body: { teamId, title: 'Secret issue', projectId, milestoneId } });
    const second = await call<Entity>(`${root}/issues`, { token, method: 'POST', body: { teamId, title: 'Second issue' } });
    expect(issue.status).toBe(201);
    expect(second.status).toBe(201);
    const issuePath = `${root}/issues/${issue.body.data.id}`;
    expect((await call(`${issuePath}/comments`, { token, method: 'POST', body: { body: 'Nested comment' } })).status).toBe(201);
    expect((await call(`${issuePath}/relations`, { token, method: 'POST', body: { toIssue: second.body.data.id } })).status).toBe(201);
    const created = await call<Entity>(`${root}/documents`, { token, method: 'POST', body: { title: 'Wiki', content: 'Version one', projectId } });
    const id = created.body.data.id;
    expect((await call(`${root}/documents/${id}`, { token, method: 'PATCH', body: { version: 1, content: 'Version two' } })).status).toBe(200);
    await db.doc(`workspaces/${source.workspaceId}/teams/${teamId}`).update({ issueCounter: 10 });

    type Manifest = { workspace: unknown; format: string; version: number; collections: string[] };
    const { body: { data: manifest } } = await call<Manifest>(`${root}/export/manifest`, { token });
    const firstPage = await call<Entity[]>(`${root}/export?collection=issues&limit=1`, { token });
    const cursor = firstPage.body.nextCursor!;
    expect(cursor).toMatch(/^c_[A-Za-z0-9_-]{32}$/);
    expect((await call(`${root}/export?collection=teams&limit=1&cursor=${cursor}`, { token })).status).toBe(400);
    expect((await call(`${root}/export/issues.csv?limit=1&cursor=${cursor}`, { token })).status).toBe(400);
    const csvPage = await fetch(`${base}/api/v1${root}/export/issues.csv?limit=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(csvPage.status).toBe(200);
    const csvCursor = csvPage.headers.get('X-Brainiac-Next-Cursor');
    expect(csvCursor).toMatch(/^c_[A-Za-z0-9_-]{32}$/);
    await csvPage.text();
    const secondCsvPage = await fetch(`${base}/api/v1${root}/export/issues.csv?limit=1&cursor=${csvCursor}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(secondCsvPage.status).toBe(200);
    await secondCsvPage.text();
    const page = async (collection: string, parentId?: string) => {
      const data: Entity[] = [];
      let cursor: string | undefined;
      do {
        const query = new URLSearchParams({ collection, limit: '1' });
        if (parentId) query.set('parentId', parentId);
        if (cursor) query.set('cursor', cursor);
        const result = await call<Entity[]>(`${root}/export?${query}`, { token });
        expect(result.status).toBe(200);
        data.push(...result.body.data);
        cursor = result.body.nextCursor;
      } while (cursor);
      expect(new Set(data.map((item) => item.id)).size).toBe(data.length);
      return data;
    };
    const collections = Object.fromEntries(await Promise.all(manifest.collections.map(async (collection) => [
      collection, await page(collection, collection === 'milestones' ? projectId : collection === 'comments' ? issue.body.data.id : undefined),
    ])));
    const backup = { format: manifest.format, version: manifest.version, workspace: manifest.workspace, collections };
    const body = { backup, newWorkspace: { slug: `backup-dst-${suffix}` } };
    const idToken = await integrationIdToken(owner);
    const validated = await call(`${root}/import/json`, { token: idToken, method: 'POST', body: { ...body, dryRun: true } });
    expect(validated.body.data).toMatchObject({ errors: 0, imported: 0 });
    expect((await db.doc(`_server/slugs/workspaces/${body.newWorkspace.slug}`).get()).exists).toBe(false);
    expect((await call(`${root}/import/json`, { token, method: 'POST', body: { backup }, key: 'populated' })).status).toBe(412);

    const result = await call<{ workspaceId: string }>(`${root}/import/json`, { token: idToken, method: 'POST', body, key: 'restore' });
    expect(result.status).toBe(200);
    expect(result.body.data).toMatchObject({ errors: 0, workspaceId: expect.any(String) });
    expect(await call(`${root}/import/json`, { token: idToken, method: 'POST', body, key: 'restore' })).toEqual(result);
    const target = db.doc(`workspaces/${result.body.data.workspaceId}`);
    expect((await target.get()).get('ownerId')).toBe(owner.uid);
    expect((await target.collection('teams').doc(teamId).get()).get('issueCounter')).toBe(10);
    expect((await target.collection('issues').doc(issue.body.data.id).get()).data()).toMatchObject({
      title: 'Secret issue', teamPrivate: true, number: 1, lastVia: 'import', projectId, milestoneId,
    });
    expect((await target.collection('issues').doc(issue.body.data.id).collection('comments').limit(1).get()).docs[0]?.get('body')).toBe('Nested comment');
    expect((await target.collection('documents').doc(id).get()).data()).toMatchObject({ content: 'Version two', version: 2, restricted: true });
    expect((await target.collection('projects').doc(projectId).get()).data()).toMatchObject({ name: 'Secret project', private: true });
    expect((await target.collection('projects').doc(projectId).collection('milestones').doc(milestoneId).get()).get('name')).toBe('Goal');
    expect((await target.collection('relations').limit(1).get()).docs[0]?.get('fromTeamId')).toBe(teamId);
  }, 30_000);
});
