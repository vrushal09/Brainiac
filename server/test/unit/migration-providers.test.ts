/** "Import everything" adapter calls against recorded transports. */
import { describe, expect, it } from 'vitest';
import { downloadName, type Downloader, type Http, type HttpRequest } from '../../src/integrations/http.js';
import { isLinearFile, linearProvider } from '../../src/integrations/providers/linear.js';
import { planeProvider } from '../../src/integrations/providers/plane.js';

function recorder(respond: (req: HttpRequest) => { status?: number; json?: unknown }) {
  const calls: HttpRequest[] = [];
  const http: Http = async (req) => { calls.push(req); const r = respond(req); return { status: r.status ?? 200, headers: {}, text: JSON.stringify(r.json ?? {}) }; };
  return { http, calls };
}
const link = { remoteId: 'team-1', remoteKey: 'ENG' };

describe('Linear migration', () => {
  it('maps links, uploaded files and relation types per issue', async () => {
    const { http, calls } = recorder(() => ({ json: { data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
      id: 'i-1',
      attachments: { nodes: [{ url: 'https://github.com/a/b/pull/1', title: 'PR' }, { url: 'https://uploads.linear.app/x/y/spec.pdf', title: 'spec.pdf' }] },
      relations: { nodes: [{ type: 'blocks', relatedIssue: { id: 'i-2' } }, { type: 'duplicate', relatedIssue: { id: 'i-3' } }, { type: 'similar', relatedIssue: { id: 'i-4' } }, { type: 'weird', relatedIssue: { id: 'i-5' } }] },
    }] } } } }));
    const r = await linearProvider('lin_api_k', http).migration!.listIssueExtras(link, null);
    expect(JSON.parse(calls[0]!.body!).query).toContain('includeArchived: true');
    expect(r.next).toBeNull();
    expect(r.items[0]).toEqual({
      remoteIssueId: 'i-1',
      links: [{ url: 'https://github.com/a/b/pull/1', title: 'PR' }],
      files: [{ url: 'https://uploads.linear.app/x/y/spec.pdf', name: 'spec.pdf' }],
      relations: [{ type: 'blocks', from: 'i-1', to: 'i-2' }, { type: 'duplicates', from: 'i-1', to: 'i-3' }, { type: 'relates', from: 'i-1', to: 'i-4' }],
    });
  });

  it('downloads only Linear-hosted files, with the API credentials', async () => {
    const seen: Record<string, string>[] = [];
    const dl: Downloader = async (_url, headers) => { seen.push(headers); return { status: 200, bytes: Buffer.from('x'), headers: { 'content-disposition': 'attachment; filename="shot.png"' } }; };
    const p = linearProvider({ token: 'tok', oauth: true }, recorder(() => ({})).http, dl);
    expect(await p.migration!.download('https://uploads.linear.app/a/b')).toMatchObject({ name: 'shot.png' });
    expect(seen[0]).toEqual({ Authorization: 'Bearer tok' });
    await expect(p.migration!.download('https://evil.test/a')).rejects.toThrow(/Not a Linear file/);
    expect(isLinearFile('http://uploads.linear.app/a')).toBe(false);
  });

  it('maps project history', async () => {
    const { http } = recorder(() => ({ json: { data: { project: { projectMilestones: { nodes: [{ id: 'm1', name: 'Beta', targetDate: '2026-12-01', sortOrder: 2, issues: { nodes: [{ id: 'i-1' }] } }] }, projectUpdates: { nodes: [{ id: 'u1', body: 'ok', health: 'atRisk', createdAt: '2026-11-02T00:00:00.000Z', user: { id: 'u', name: 'Ada' } }] } } } } }));
    const m = linearProvider('k', http).migration!;
    const h = await m.projectHistory!('11111111-1111-4111-8111-111111111111');
    expect(h.milestones[0]).toMatchObject({ name: 'Beta', position: 2, issueIds: ['i-1'] });
    expect(h.updates[0]).toMatchObject({ health: 'at_risk', authorName: 'Ada' });
  });
});

describe('Plane migration', () => {
  const opts = { baseUrl: 'https://api.plane.so', workspaceSlug: 'acme', spacing: 0 };
  it('maps work-item links, attachments and both directions of relations', async () => {
    const { http } = recorder((req) => {
      if (req.url.includes('/links/')) return { json: { results: [{ url: 'https://docs.test/a', title: 'Spec' }] } };
      if (req.url.includes('/attachments/')) return { json: { results: [{ id: 'att-1', asset_url: null, attributes: { name: 'mock.png' } }] } };
      if (req.url.includes('/relations/')) return { json: { blocking: ['w-2'], blocked_by: [{ id: 'w-3' }], relates_to: ['w-4'], duplicate: [] } };
      return { json: { results: [{ id: 'w-1' }], next: null } };
    });
    const r = await planeProvider('k', http, opts).migration!.listIssueExtras({ remoteId: 'p-1', remoteKey: 'WEB' }, null);
    expect(r.items[0]).toEqual({
      remoteIssueId: 'w-1',
      links: [{ url: 'https://docs.test/a', title: 'Spec' }],
      files: [{ url: 'https://api.plane.so/api/v2/workspaces/acme/projects/p-1/work-items/w-1/attachments/att-1/', name: 'mock.png' }],
      relations: [{ type: 'blocks', from: 'w-1', to: 'w-2' }, { type: 'blocks', from: 'w-3', to: 'w-1' }, { type: 'relates', from: 'w-1', to: 'w-4' }],
    });
    expect(planeProvider('k', http, opts).migration!.isFileUrl(r.items[0]!.files[0]!.url)).toBe(true);
  });
});

it('derives safe download names', () => {
  expect(downloadName('https://x.test/a/b/report%20v2.pdf', {})).toBe('report v2.pdf');
  expect(downloadName('https://x.test/a', { 'content-disposition': "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf" })).toBe('résumé.pdf');
  expect(downloadName('https://x.test/', { 'content-disposition': 'attachment; filename="../../etc/passwd"' })).toBe('....etcpasswd');
});
