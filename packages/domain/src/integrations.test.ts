import { describe, expect, it } from 'vitest';
import {
  initialSnapshot, integrationActionSchema, linearPriorityToLocal, linearProjectStateToLocal, localProjectStateToLinear, localPriorityToPlane, mergeInbound, mirroredId,
  planeStateCategory, planOutbound, planePriorityToLocal, remoteIdOf, snapshotAfterPush, suggestTeamKey,
  type FieldValues, type SyncField, type SyncMapper,
} from './integrations.js';
import { htmlToMarkdown, markdownToHtml } from './markdown-html.js';

const FIELDS: SyncField[] = ['title', 'description', 'status', 'priority', 'assignees', 'labels', 'parent', 'archived'];

/** Remote ids are "r:<x>", local ids "<x>"; "ghost" has no local counterpart; status "yg-only" has no remote one. */
const mapper: SyncMapper = {
  toLocal: (f, v) => {
    if (f === 'status' || f === 'parent') return v === null ? null : String(v).startsWith('r:') ? String(v).slice(2) : undefined;
    if (f === 'description') return `md(${String(v)})`;
    return v;
  },
  toRemote: (f, v) => {
    if (f === 'status') return v === 'yg-only' ? undefined : `r:${String(v)}`;
    if (f === 'parent') return v === null ? null : `r:${String(v)}`;
    if (f === 'description') return `html(${String(v)})`;
    return v;
  },
  idToLocal: (_f, id) => (id === 'r:ghost' ? undefined : id.slice(2)),
  idToRemote: (_f, id) => `r:${id}`,
};

const local: FieldValues = { title: 'A', description: 'md(x)', status: 'todo', priority: 2, assignees: ['u1'], labels: [], parent: null, archived: false };
const remote: FieldValues = { title: 'A', description: 'x', status: 'r:todo', priority: 2, assignees: ['r:u1', 'r:ghost'], labels: [], parent: null, archived: false };

describe('three-way sync merge', () => {
  const snap = initialSnapshot(FIELDS, local, remote, mapper);

  it('ignores echoes: no change on either side means nothing to do', () => {
    expect(mergeInbound(FIELDS, remote, local, snap, mapper).patch).toEqual({});
    expect(planOutbound(FIELDS, local, snap, mapper).patch).toEqual({});
  });

  it('applies only fields the remote side changed, converting representations', () => {
    const r = mergeInbound(FIELDS, { ...remote, title: 'B', description: 'y' }, { ...local, priority: 4 }, snap, mapper);
    expect(r.patch).toEqual({ title: 'B', description: 'md(y)' });
    // The local priority edit is untouched and still pending for the push.
    expect(planOutbound(FIELDS, { ...local, priority: 4, title: 'B', description: 'md(y)' }, r.snapshot, mapper).patch).toEqual({ priority: 4 });
  });

  it('pushes only local changes; set fields keep remote-only members', () => {
    const plan = planOutbound(FIELDS, { ...local, assignees: ['u1', 'u2'], status: 'doing' }, snap, mapper);
    expect(plan.patch).toEqual({ assignees: ['r:u1', 'r:ghost', 'r:u2'], status: 'r:doing' });
    const removed = planOutbound(FIELDS, { ...local, assignees: [] }, snap, mapper);
    expect(removed.patch.assignees).toEqual(['r:ghost']);
  });

  it('skips values the other side cannot represent and retries unresolved ones later', () => {
    expect(planOutbound(FIELDS, { ...local, status: 'yg-only' }, snap, mapper)).toMatchObject({ patch: {}, skipped: ['status'] });
    const r = mergeInbound(FIELDS, { ...remote, parent: 'x:unknown' }, local, snap, mapper);
    expect(r.patch).toEqual({});
    expect(r.snapshot.remote.parent).toBe(null); // not advanced → re-evaluated next pull
  });

  it('merges set deltas from both sides', () => {
    const r = mergeInbound(FIELDS, { ...remote, labels: ['r:l1'] }, { ...local, labels: ['l2'] }, initialSnapshot(FIELDS, local, remote, mapper), mapper);
    expect(r.patch.labels).toEqual(['l2', 'l1']);
  });

  it('resolves true conflicts by recency', () => {
    const both = { ...local, title: 'Local' };
    const remoteWins = mergeInbound(FIELDS, { ...remote, title: 'Remote' }, both, snap, mapper, false);
    expect(remoteWins).toMatchObject({ patch: { title: 'Remote' }, conflicts: ['title'] });
    const localWins = mergeInbound(FIELDS, { ...remote, title: 'Remote' }, both, snap, mapper, true);
    expect(localWins.patch).toEqual({});
    expect(planOutbound(FIELDS, both, localWins.snapshot, mapper).patch).toEqual({ title: 'Local' });
  });

  it('records pushes so the provider echo is a no-op even after lossy conversion', () => {
    const edited = { ...local, description: 'md(z)' };
    const plan = planOutbound(FIELDS, edited, snap, mapper);
    expect(plan.patch).toEqual({ description: 'html(md(z))' });
    const after = snapshotAfterPush(snap, plan, { description: '<p>sanitized</p>' }, mapper);
    expect(mergeInbound(FIELDS, { ...remote, description: '<p>sanitized</p>' }, edited, after, mapper).patch).toEqual({});
  });
  it('never pushes an empty value for a field the item has not synced yet (fields added later)', () => {
    const fields: SyncField[] = [...FIELDS, 'project'];
    // Snapshot from before `project` was synced: an empty local project must not wipe the remote one.
    expect(planOutbound(fields, { ...local, project: null }, snap, mapper).patch).toEqual({});
    expect(planOutbound(fields, { ...local, project: 'p1' }, snap, mapper).patch).toEqual({ project: 'p1' });
    // Once pulled, clearing it is a real change and is pushed.
    const pulled = mergeInbound(fields, { ...remote, project: 'r:p1' }, { ...local, project: null }, snap, { ...mapper, toLocal: (f, v) => (f === 'project' ? String(v).slice(2) : mapper.toLocal(f, v)) });
    expect(pulled.patch).toEqual({ project: 'p1' });
    expect(planOutbound(fields, { ...local, project: null }, pulled.snapshot, mapper).patch).toEqual({ project: null });
  });

  it('maps Linear project statuses to vBot project states and back', () => {
    expect(['backlog', 'planned', 'started', 'paused', 'completed', 'canceled', 'weird'].map(linearProjectStateToLocal))
      .toEqual(['planned', 'planned', 'active', 'paused', 'completed', 'canceled', 'planned']);
    for (const s of ['planned', 'active', 'paused', 'completed', 'canceled'] as const) expect(linearProjectStateToLocal(localProjectStateToLinear(s)[0]!)).toBe(s);
  });
});

describe('value mapping', () => {
  it('maps priorities and Plane state groups', () => {
    expect([0, 1, 2, 3, 4].map((p) => localPriorityToPlane(p as 0))).toEqual(['none', 'urgent', 'high', 'medium', 'low']);
    expect(planePriorityToLocal('medium')).toBe(3);
    expect(planePriorityToLocal('weird')).toBe(0);
    expect(linearPriorityToLocal(7)).toBe(0);
    expect(planeStateCategory('cancelled')).toBe('canceled');
    expect(planeStateCategory('triage')).toBe('backlog');
  });

  it('mirrors remote ids into rules-safe local ids and back', () => {
    const id = mirroredId('lnk1', '5f1c-uuid');
    expect(id).toBe('lnk1_5f1c-uuid');
    expect(remoteIdOf('lnk1', id)).toBe('5f1c-uuid');
    expect(remoteIdOf('lnk1', 'local-status')).toBeNull();
  });

  it('suggests a free team key', () => {
    expect(suggestTeamKey('ENG', [], 'linear')).toBe('ENG');
    expect(suggestTeamKey('ENG', ['ENG'], 'linear')).toBe('LENG');
    expect(suggestTeamKey('web-app', ['WEBAPP', 'PWEBAP'], 'plane')).toBe('WEBAP2');
  });

  it('validates callable input, including self-hosted Plane origins', () => {
    const ok = integrationActionSchema.parse({ action: 'connect', workspaceId: 'w1', provider: 'plane', apiKey: 'plane_api_abcdef', workspaceSlug: 'acme' });
    expect(ok).toMatchObject({ baseUrl: 'https://api.plane.so' });
    expect(integrationActionSchema.safeParse({ action: 'connect', workspaceId: 'w1', provider: 'plane', apiKey: 'plane_api_abcdef', workspaceSlug: 'acme', baseUrl: 'http://10.0.0.1' }).success).toBe(false);
    expect(integrationActionSchema.safeParse({ action: 'connect', workspaceId: 'w1', provider: 'plane', apiKey: 'plane_api_abcdef', workspaceSlug: 'acme', baseUrl: 'https://plane.example.com/api?x' }).success).toBe(false);
    expect(integrationActionSchema.safeParse({ action: 'connect', workspaceId: 'w1', provider: 'linear', apiKey: 'has space key' }).success).toBe(false);
  });
});

describe('markdown ↔ html', () => {
  it('renders markdown to escaped html', () => {
    expect(markdownToHtml('# Title\n\nHello **bold** and *it* `<x>`\nnext')).toBe('<h1>Title</h1><p>Hello <strong>bold</strong> and <em>it</em> <code>&lt;x&gt;</code><br>next</p>');
    expect(markdownToHtml('- a\n  - b\n- [x] done\n\n1. one')).toBe('<ul><li>a<ul><li>b</li></ul></li><li>[x] done</li></ul><ol><li>one</li></ol>');
    expect(markdownToHtml('```ts\nconst a = "<b>";\n```')).toBe('<pre><code class="language-ts">const a = &quot;&lt;b&gt;&quot;;</code></pre>');
    expect(markdownToHtml('[ok](https://x.dev) [bad](javascript:alert(1)) <script>')).toBe('<p><a href="https://x.dev">ok</a> [bad](javascript:alert(1)) &lt;script&gt;</p>');
    expect(markdownToHtml('> quote\n\n---')).toBe('<blockquote><p>quote</p></blockquote><hr>');
  });

  it('converts html to markdown, dropping unsafe content', () => {
    expect(htmlToMarkdown('<h2>Plan</h2><p>Do <strong>this</strong> &amp; <em>that</em><br>then</p><ul><li><p>one</p></li><li>two<ul><li>deep</li></ul></li></ul>'))
      .toBe('## Plan\n\nDo **this** & *that*\nthen\n\n- one\n- two\n  - deep');
    expect(htmlToMarkdown('<p><a href="javascript:x">click</a> <a href="https://y.dev">site</a></p><script>alert(1)</script>')).toBe('click [site](https://y.dev)');
    expect(htmlToMarkdown('<pre><code>a &lt; b\n  c</code></pre><p>after</p>')).toBe('```\na < b\n  c\n```\n\nafter');
    expect(htmlToMarkdown('<p>Hi <mention-component label="Ada"></mention-component></p><image-component src="https://i.dev/a.png"></image-component>')).toBe('Hi @Ada\n\n![](https://i.dev/a.png)');
    expect(htmlToMarkdown('<ol><li>a</li><li>b</li></ol><blockquote><p>q</p></blockquote>')).toBe('1. a\n2. b\n\n> q');
  });

  it('round-trips common markdown', () => {
    const md = '## Steps\n\n1. Build\n2. Test **all** the `things`\n\nSee [docs](https://example.com).';
    expect(htmlToMarkdown(markdownToHtml(md))).toBe(md);
  });
});

describe('extractUrls', () => {
  it('finds image, link and bare URLs without trailing punctuation', async () => {
    const { extractUrls } = await import('./integrations.js');
    const md = 'See ![shot](https://uploads.linear.app/a/b/c.png) and [doc](https://uploads.linear.app/x.pdf), also https://example.com/y. Dup https://example.com/y';
    expect(extractUrls(md)).toEqual(['https://uploads.linear.app/a/b/c.png', 'https://uploads.linear.app/x.pdf', 'https://example.com/y']);
    expect(extractUrls('no links, http://insecure.test')).toEqual([]);
  });
});
