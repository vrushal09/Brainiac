/** Provider adapters against a recorded fake transport: request shapes, parsing, errors. */
import { describe, expect, it } from 'vitest';
import { open, seal } from '../../src/integrations/crypto.js';
import { parseDelivery } from '../../src/integrations/functions.js';
import type { Http, HttpRequest, HttpResponse } from '../../src/integrations/http.js';
import { linearProvider } from '../../src/integrations/providers/linear.js';
import { planeProvider } from '../../src/integrations/providers/plane.js';
import { ProviderError } from '../../src/integrations/providers/types.js';
import { publicHookBase } from '../../src/integrations/service.js';

function recorder(respond: (req: HttpRequest) => Partial<HttpResponse> & { json?: unknown }) {
  const calls: HttpRequest[] = [];
  const http: Http = async (req) => {
    calls.push(req);
    const r = respond(req);
    return { status: r.status ?? 200, headers: r.headers ?? {}, text: r.text ?? JSON.stringify(r.json ?? {}) };
  };
  return { http, calls };
}

const linearIssue = {
  id: '11111111-1111-4111-8111-111111111111', identifier: 'ENG-7', url: 'https://linear.app/acme/issue/ENG-7', title: 'Fix login',
  description: 'Steps **here**', priority: 2, estimate: 3, dueDate: '2026-12-31', createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z', archivedAt: null, state: { id: 'st-1' }, assignee: { id: 'u-1' },
  labels: { nodes: [{ id: 'lb-2' }, { id: 'lb-1' }] }, parent: null, creator: { id: 'u-2' },
  comments: { nodes: [{ id: 'c-1', body: 'Looks good', createdAt: '2026-12-01T01:00:00.000Z', updatedAt: '2026-12-01T01:00:00.000Z', user: { id: 'u-2', name: 'Ada' }, botActor: null }], pageInfo: { hasNextPage: false } },
};

describe('Linear adapter', () => {
  const link = { remoteId: 'team-1', remoteKey: 'ENG' };

  it('sends the raw API key and maps issues into sync fields', async () => {
    const { http, calls } = recorder(() => ({ json: { data: { issues: { nodes: [linearIssue], pageInfo: { hasNextPage: true, endCursor: 'cur-2' } } } } }));
    const page = await linearProvider('lin_api_secret', http).listIssues(link, Date.parse('2026-12-01T00:00:00Z'), null);
    expect(calls[0]!.headers.Authorization).toBe('lin_api_secret');
    expect(calls[0]!.url).toBe('https://api.linear.app/graphql');
    const sent = JSON.parse(calls[0]!.body!) as { query: string };
    expect(sent.query).toContain('team: { id: { eq: "team-1" } }');
    expect(sent.query).toContain('updatedAt: { gte: "2026-12-01T00:00:00.000Z" }');
    expect(page.next).toBe('cur-2');
    expect(page.issues[0]).toMatchObject({
      id: linearIssue.id, identifier: 'ENG-7', commentsComplete: true,
      fields: { title: 'Fix login', status: 'st-1', priority: 2, assignees: ['u-1'], labels: ['lb-1', 'lb-2'], estimate: 3, archived: false },
    });
    expect(page.issues[0]!.comments![0]).toMatchObject({ id: 'c-1', authorId: 'u-2', authorName: 'Ada', body: 'Looks good' });
  });

  it('creates with the pre-assigned id and adopts a create that already landed', async () => {
    let first = true;
    const { http, calls } = recorder((req) => {
      const q = (JSON.parse(req.body!) as { query: string }).query;
      if (q.includes('issueCreate')) {
        if (first) { first = false; return { json: { errors: [{ message: 'Entity already exists' }] } }; }
      }
      return { json: { data: { issue: linearIssue } } };
    });
    const created = await linearProvider('k', http).createIssue(link, { title: 'Fix login', assignees: ['u-1'], estimate: 2.6 }, 'local1', linearIssue.id);
    expect(created.id).toBe(linearIssue.id);
    const input = (JSON.parse(calls[0]!.body!) as { variables: { input: Record<string, unknown> } }).variables.input;
    expect(input).toEqual({ id: linearIssue.id, teamId: 'team-1', title: 'Fix login', assigneeId: 'u-1', estimate: 3 });
  });

  it('maps auth, rate limit and not-found errors', async () => {
    const auth = recorder(() => ({ status: 401, json: { errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] } }));
    await expect(linearProvider('bad', auth.http).whoami()).rejects.toMatchObject({ status: 401 });
    const limited = recorder(() => ({ status: 429, headers: { 'retry-after': '30' }, json: { errors: [{ message: 'Rate limited', extensions: { code: 'RATELIMITED' } }] } }));
    await expect(linearProvider('k', limited.http).listTeams()).rejects.toMatchObject({ status: 429, retryAfterMs: 30_000 });
    const missing = recorder(() => ({ json: { errors: [{ message: 'Entity not found: Issue' }] } }));
    expect(await linearProvider('k', missing.http).getIssue(link, 'abc-123')).toBeNull();
  });

  it('refuses ids that could break out of a query literal', async () => {
    const { http } = recorder(() => ({ json: { data: {} } }));
    await expect(linearProvider('k', http).getIssue(link, 'x") { id } #')).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('Plane adapter', () => {
  const opts = { baseUrl: 'https://api.plane.so', workspaceSlug: 'acme', spacing: 0 };
  const link = { remoteId: 'proj-1', remoteKey: 'WEB' };
  const item = {
    id: 'wi-1', name: 'Landing page', description_html: '<p>Hello <strong>there</strong></p>', priority: 'high', state_id: 'st-1',
    assignee_ids: ['u-2', 'u-1'], label_ids: [], parent_id: null, sequence_id: 42, start_date: '2026-12-01', target_date: '2026-12-20',
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', archived_at: null, external_id: 'yg-issue-1', external_source: 'yg',
  };

  it('pages work items updated since the cursor and builds browse URLs', async () => {
    const { http, calls } = recorder(() => ({ json: { data: [item], next: 50, total_count: 51 } }));
    const page = await planeProvider('plane_api_x', http, opts).listIssues(link, Date.parse('2026-12-01T00:00:00Z'), null);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/api/v2/workspaces/acme/projects/proj-1/work-items/');
    expect(url.searchParams.get('updated_at__gte')).toBe('2026-12-01T00:00:00.000Z');
    expect(url.searchParams.get('fields')).toContain('description_html');
    expect(calls[0]!.headers['X-API-Key']).toBe('plane_api_x');
    expect(page.next).toBe('50');
    expect(page.issues[0]).toMatchObject({
      identifier: 'WEB-42', url: 'https://app.plane.so/acme/browse/WEB-42/', ygIssueId: 'yg-issue-1',
      fields: { priority: 2, assignees: ['u-1', 'u-2'], startDate: '2026-12-01', dueDate: '2026-12-20', description: '<p>Hello <strong>there</strong></p>' },
    });
  });

  it('tags creates with external ids and adopts an earlier attempt', async () => {
    const { http, calls } = recorder((req) => (req.method === 'GET' ? { json: { data: [] } } : { status: 201, json: item }));
    await planeProvider('k', http, opts).createIssue(link, { title: 'Landing page', priority: 4, status: 'st-1', description: '' }, 'yg-issue-1', null);
    expect(new URL(calls[0]!.url).searchParams.get('external_id')).toBe('yg-issue-1');
    expect(JSON.parse(calls[1]!.body!)).toEqual({ name: 'Landing page', priority: 'low', state_id: 'st-1', description_html: '<p></p>', external_source: 'yg', external_id: 'yg-issue-1' });

    const again = recorder(() => ({ json: { data: [item] } }));
    await planeProvider('k', again.http, opts).createIssue(link, { title: 'Landing page' }, 'yg-issue-1', null);
    expect(again.calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('archives through the archive endpoint and treats unreadable archived items as archived', async () => {
    const { http, calls } = recorder((req) => (req.method === 'GET' ? { status: 404, text: '' } : { json: { ...item, archived_at: '2026-12-03T00:00:00Z' } }));
    const r = await planeProvider('k', http, opts).updateIssue(link, 'wi-1', { archived: true });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['POST /api/v2/workspaces/acme/projects/proj-1/work-items/wi-1/archive/', 'GET /api/v2/workspaces/acme/projects/proj-1/work-items/wi-1/']);
    expect(r.fields).toEqual({ archived: true });
  });

  it('keeps self-hosted origins for links', async () => {
    const { http } = recorder(() => ({ json: { data: [item], next: null } }));
    const page = await planeProvider('k', http, { ...opts, baseUrl: 'https://plane.example.com' }).listIssues(link, 0, null);
    expect(page.issues[0]!.url).toBe('https://plane.example.com/acme/browse/WEB-42/');
    expect(page.next).toBeNull();
  });
});

describe('webhooks and secrets', () => {
  it('extracts only the remote issue or project id from deliveries', () => {
    expect(parseDelivery({ type: 'Issue', action: 'update', data: { id: 'abc-1', title: 'ignored' } })).toEqual({ remoteIssueId: 'abc-1', projectId: null });
    expect(parseDelivery({ type: 'Comment', action: 'create', data: { id: 'c1', issueId: 'abc-2' } })).toEqual({ remoteIssueId: 'abc-2', projectId: null });
    expect(parseDelivery({ type: 'Project', action: 'update', data: { id: 'p-1', name: 'ignored' } })).toEqual({ remoteProjectId: 'p-1' });
    expect(parseDelivery({ type: 'ProjectUpdate', data: { id: 'pu' } })).toBeNull();
    expect(parseDelivery({ event: 'workitem.updated', entity_id: 'wi-9', data: { id: 'wi-9', project_id: 'proj-1' } })).toEqual({ remoteIssueId: 'wi-9', projectId: 'proj-1' });
    expect(parseDelivery({ event: 'workitem.comment.created', data: { id: 'cm', work_item_id: 'wi-9', project_id: 'proj-1' } })).toEqual({ remoteIssueId: 'wi-9', projectId: 'proj-1' });
    expect(parseDelivery({ type: 'Issue', data: { id: '../../x' } })).toBeNull();
  });

  it('seals credentials bound to their record', () => {
    const saved = process.env.INTEGRATION_KEY;
    process.env.INTEGRATION_KEY = Buffer.alloc(32, 7).toString('base64');
    const sealed = seal('lin_api_secret', 'ws/int1');
    expect(JSON.stringify(sealed)).not.toContain('lin_api_secret');
    expect(open(sealed, 'ws/int1')).toBe('lin_api_secret');
    expect(() => open(sealed, 'ws/int2')).toThrow();
    if (saved === undefined) delete process.env.INTEGRATION_KEY; else process.env.INTEGRATION_KEY = saved;
  });

  it('only registers webhooks on a public origin', () => {
    expect(publicHookBase({})).toBeNull();
    expect(publicHookBase({ YG_PUBLIC_URL: 'https://yg.example.com' })).toBe('https://yg.example.com');
    expect(publicHookBase({ YG_PUBLIC_URL: 'http://insecure.example' })).toBeNull();
  });
});

describe('one-click connect (OAuth) credentials', () => {
  const link = { remoteId: 'team-1', remoteKey: 'ENG' };
  const comment = { id: 'c-9', body: 'On it', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', user: null, botActor: { name: 'vBot' } };

  it('Linear: OAuth tokens go as Bearer and comments carry the vBot author natively', async () => {
    const { http, calls } = recorder(() => ({ json: { data: { commentCreate: { success: true, comment } } } }));
    const p = linearProvider({ token: 'oauth-tok', oauth: true }, http);
    expect(p.nativeAttribution).toBe(true);
    await p.createComment(link, linearIssue.id, 'On it', 'local-1', '22222222-2222-4222-8222-222222222222', { name: 'Yash', avatarUrl: 'https://lh3.googleusercontent.com/a/x' });
    expect(calls[0]!.headers.Authorization).toBe('Bearer oauth-tok');
    const input = (JSON.parse(calls[0]!.body!) as { variables: { input: Record<string, unknown> } }).variables.input;
    expect(input).toMatchObject({ body: 'On it', createAsUser: 'Yash', displayIconUrl: 'https://lh3.googleusercontent.com/a/x' });
  });

  it('Linear: API keys stay raw and never send createAsUser (only app-actor tokens may)', async () => {
    const { http, calls } = recorder(() => ({ json: { data: { commentCreate: { success: true, comment } } } }));
    const p = linearProvider('lin_api_k', http);
    expect(p.nativeAttribution).toBe(false);
    await p.createComment(link, linearIssue.id, 'On it', 'local-1', null, { name: 'Yash', avatarUrl: 'http://insecure.example/x.png' });
    expect(calls[0]!.headers.Authorization).toBe('lin_api_k');
    expect(JSON.parse(calls[0]!.body!).variables.input.createAsUser).toBeUndefined();
  });

  it('Plane: OAuth tokens go as Bearer instead of X-API-Key', async () => {
    const { http, calls } = recorder(() => ({ json: { results: [], next_page_results: false } }));
    await planeProvider({ token: 'pln-tok', oauth: true }, http, { baseUrl: 'https://api.plane.so', workspaceSlug: 'acme', spacing: 0 }).listTeams();
    expect(calls[0]!.headers.Authorization).toBe('Bearer pln-tok');
    expect(calls[0]!.headers['X-API-Key']).toBeUndefined();
  });

  it('routes Linear issue deliveries to their team (app-level webhook)', () => {
    expect(parseDelivery({ type: 'Issue', data: { id: linearIssue.id, teamId: 'team-1' } })).toEqual({ remoteIssueId: linearIssue.id, projectId: 'team-1' });
  });
});
