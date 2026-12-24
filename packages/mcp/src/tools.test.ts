import { describe, expect, it, vi } from 'vitest';
import { createHttpClient } from './http-client.js';
import { operationEntries, routes, type BrainiacClient } from './contracts.js';
import { tools, toolsFor } from './tools.js';

const getTool = (name: string) => tools.find((tool) => tool.name === name)!;
const fake = () => Object.fromEntries(operationEntries().map(([name]) => [
  name, vi.fn().mockResolvedValue({ data: { ok: true } }),
])) as unknown as BrainiacClient;

describe('MCP tool definitions', () => {
  it('validates arguments and uses issue creation defaults', async () => {
    const client = fake();
    const tool = getTool('create_issue');
    const issue = { workspaceId: 'ws', teamId: 't', title: 'Issue' };
    await expect(tool.handler(client, { ...issue, priority: 8 })).rejects.toThrow();
    expect(client.createIssue).not.toHaveBeenCalled();
    await expect(tool.handler(client, issue)).resolves.toEqual({ data: { ok: true } });
    expect(client.createIssue).toHaveBeenCalledWith(expect.objectContaining({ ...issue, priority: 0, assigneeIds: [] }));
  });

  it('preserves omission on patches and rejects unknown fields', async () => {
    const client = fake();
    const args = { workspaceId: 'ws', issueId: 'ENG-1', title: 'Rename' };
    await getTool('update_issue').handler(client, args);
    expect(client.updateIssue).toHaveBeenCalledWith(args);
    expect(routes.updateProject.body.parse({ health: 'off_track' })).toEqual({ health: 'off_track' });
    expect(routes.updateDocument.body.parse({ version: 2 })).toEqual({ version: 2 });
    await expect(getTool('update_issue').handler(client, { ...args, deletedAt: 1 })).rejects.toThrow();
  });

  it('requires literal confirmation before calling delete', async () => {
    const client = fake();
    const manage = getTool('manage_milestone');
    const args = { workspaceId: 'ws', projectId: 'p', milestoneId: 'm', action: 'delete' };
    await expect(manage.handler(client, args)).rejects.toThrow();
    await expect(manage.handler(client, { ...args, confirm: false })).rejects.toThrow();
    expect(client.deleteMilestone).not.toHaveBeenCalled();
    await manage.handler(client, { ...args, confirm: true });
    expect(client.deleteMilestone).toHaveBeenCalledWith({ workspaceId: 'ws', projectId: 'p', milestoneId: 'm', confirm: true });
  });

  it('exposes only read tools on the read-only endpoint and labels content on every tool', () => {
    expect(tools).toHaveLength(34);
    expect(toolsFor(true)).toEqual(tools.filter((tool) => tool.readOnly));
    expect(toolsFor(true).map((tool) => tool.name)).not.toContain('manage_milestone');
    expect(toolsFor(true).map((tool) => tool.name)).toContain('my_summary');
    for (const tool of tools) expect(tool.description).toContain('untrusted user content');
  });

  it('keeps starting runs off the read-only endpoint', () => {
    const readOnly = toolsFor(true).map((tool) => tool.name);
    expect(readOnly).toEqual(expect.arrayContaining(['list_agent_runs', 'list_agent_targets']));
    expect(readOnly).not.toContain('start_agent_run');
  });
});

it('maps REST paths, query and bodies and rejects redirects', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [], nextCursor: '4:i' }));
  const client = createHttpClient('http://localhost:5100/api/v1/', 'brp_ws.id.example', fetcher);
  await expect(client.listIssues({ workspaceId: 'ws', limit: 1, includeArchived: false }))
    .resolves.toEqual({ data: [], nextCursor: '4:i' });
  expect(String(fetcher.mock.calls[0]?.[0])).toBe('http://localhost:5100/api/v1/workspaces/ws/issues?limit=1&includeArchived=false');
  await client.updateIssue({ workspaceId: 'ws', issueId: 'ENG-1', priority: 1 });
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ redirect: 'error', method: 'PATCH', body: '{"priority":1}' });
});
