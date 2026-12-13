import { describe, expect, it } from 'vitest';
import { resolvePermissions } from './roles.js';
import {
  commentWebhookChange, isPublicWebhookAddress, issueWebhookChanges, MAX_WEBHOOK_BODY_BYTES,
  projectWebhookChange, publicWebhookUrl, webhookBody, webhookCreateSchema, webhookMatches,
  webhookSignature, webhookUpdateSchema,
} from './webhooks.js';

describe('webhook URL policy', () => {
  it.each([
    'http://example.test', 'ftp://example.test', 'https://example.test:444', 'https://example.test:80',
    'https://user:password@example.test', 'https://@example.test', 'https://example.test\\@127.0.0.1',
    'https://localhost', 'https://LOCALHOST.', 'https://name.localhost.', 'https://workstation',
    'https://metadata.google.internal.', 'https://metadata.google.internal..', 'https://home.arpa.',
    'https://127.0.0.1', 'https://127.0.0.1.', 'https://127.1', 'https://2130706433',
    'https://0177.0.0.1', 'https://0x7f000001', 'https://%31%32%37.0.0.1%2e',
    'https://169.254.169.254', 'https://2852039166', 'https://0xA9FEA9FE', 'https://0251.0376.0251.0376',
    'https://0.0.0.0', 'https://10.0.0.1', 'https://100.127.255.255', 'https://172.16.0.1',
    'https://192.168.0.1', 'https://224.1.2.3', 'https://240.0.0.1', 'https://168.63.129.16',
    'https://[::]', 'https://[::1]', 'https://[fd00:ec2::254]', 'https://[fe80::1234]',
    'https://[ff02::1]', 'https://[::ffff:127.0.0.1]', 'https://[::FFFF:7F00:1]',
    'https://[64:ff9b::a9fe:a9fe]', 'https://[2002:7f00:1::]',
  ])('rejects %s', (url) => {
    expect(publicWebhookUrl(url)).toBeNull();
    expect(webhookCreateSchema.safeParse({ url, events: ['issue.created'] }).success).toBe(false);
  });

  it('allows public hostnames and global unicast addresses on approved ports', () => {
    expect(publicWebhookUrl('https://Example.test.:443/webhook')?.href).toBe('https://example.test/webhook');
    expect(publicWebhookUrl('https://example.test:8443/webhook')?.port).toBe('8443');
    expect(publicWebhookUrl('https://[2606:4700::1111]')?.hostname).toBe('[2606:4700::1111]');
    expect(publicWebhookUrl('https://8.8.8.8')?.hostname).toBe('8.8.8.8');
    expect(isPublicWebhookAddress('100.128.0.1')).toBe(true);
    expect(isPublicWebhookAddress('172.32.0.1')).toBe(true);
    expect(isPublicWebhookAddress('not.an.ip')).toBe(false);
    // NAT64 is as public as the IPv4 address it carries.
    expect(isPublicWebhookAddress('64:ff9b::14cf:4955')).toBe(true);
    expect(isPublicWebhookAddress('64:ff9b::20.207.73.85')).toBe(true);
    for (const inside of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0']) {
      expect(isPublicWebhookAddress(`64:ff9b::${inside}`), inside).toBe(false);
    }
    expect(isPublicWebhookAddress('64:ff9b:1::14cf:4955')).toBe(false);
    expect(isPublicWebhookAddress('127.000.0.1')).toBe(false);
  });

  it('requires a distinct, nonempty event selection and valid team IDs', () => {
    const url = 'https://example.test';
    for (const events of [[], ['x'], ['issue.created', 'issue.created']]) {
      expect(webhookCreateSchema.safeParse({ url, events }).success).toBe(false);
    }
    expect(webhookCreateSchema.safeParse({ url, events: ['issue.created'], teamIds: ['thing/slash'] }).success).toBe(false);
    expect(webhookUpdateSchema.safeParse({ teamIds: null }).success).toBe(true);
    expect(webhookUpdateSchema.safeParse({}).success).toBe(false);
  });

  it('keeps webhook permissions admin-only even with custom role grants', () => {
    const custom = { id: 'custom', name: 'Custom', baseRole: 'admin', grant: [], revoke: [] } as const;
    expect(resolvePermissions('member', { ...custom, grant: ['webhooks.manage'], revoke: [] }).has('webhooks.manage')).toBe(false);
    expect(resolvePermissions('admin').has('webhooks.manage')).toBe(true);
    expect(resolvePermissions('owner').has('webhooks.manage')).toBe(true);
    expect(resolvePermissions('admin', { ...custom, grant: [], revoke: ['webhooks.manage'] }).has('webhooks.manage')).toBe(false);
  });
});

describe('webhook event data', () => {
  const issue = { teamId: 'sec', teamPrivate: true, title: 'Task' };

  it('emits lifecycle events and suppresses drafts, bookkeeping writes and duplicate trash purges', () => {
    const events = (before?: Parameters<typeof issueWebhookChanges>[1], after?: Parameters<typeof issueWebhookChanges>[2]) =>
      issueWebhookChanges('i1', before, after).map(({ event }) => event);
    expect(events(undefined, issue)).toEqual(['issue.created']);
    expect(events(undefined, { ...issue, draft: true })).toEqual([]);
    expect(events({ ...issue, draft: true }, issue)).toEqual(['issue.created']);
    expect(events(issue, { ...issue, title: 'Edited' })).toEqual(['issue.updated']);
    expect(events(issue, { ...issue, subscriberIds: ['a'] })).toEqual([]);
    expect(events(issue, { ...issue, archivedAt: 1 })).toEqual(['issue.archived']);
    expect(events(issue, { ...issue, deletedAt: 1 })).toEqual(['issue.deleted']);
    expect(events(issue)).toEqual(['issue.deleted']);
    expect(events({ ...issue, deletedAt: 1 })).toEqual([]);
  });

  it('filters on affected teams and ignores changes to project counters', () => {
    const project = { teamIds: ['old'], name: 'Project', issueCount: 1 };
    expect(projectWebhookChange('p1', project, { ...project, issueCount: 2 })).toBeNull();
    const change = projectWebhookChange('p1', project, { ...project, teamIds: ['new'] })!;
    expect(webhookMatches({ events: ['project.updated'], teamIds: ['old'] }, change)).toBe(true);
    expect(webhookMatches({ events: ['project.updated'], teamIds: ['elsewhere'] }, change)).toBe(false);
    expect(commentWebhookChange('c1', 'i1', issue, { body: 'comment' })?.data).toMatchObject({
      id: 'c1', issueId: 'i1', teamId: 'sec', teamPrivate: true, body: 'comment',
    });
  });

  it('keeps oversized Unicode payloads below the byte limit and marks omitted content', () => {
    const change = issueWebhookChanges('i1', undefined, { ...issue, description: '😀'.repeat(20_000) })[0]!;
    const body = webhookBody('evt', 'ws', 1, change);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(MAX_WEBHOOK_BODY_BYTES);
    expect(JSON.parse(body)).toMatchObject({ contentOmitted: true, data: { id: 'i1', teamPrivate: true } });
    expect(JSON.parse(body).data).not.toHaveProperty('description');
  });

  it('signs the timestamp and exact UTF-8 JSON bytes', async () => {
    const body = '{"title":"修正"}';
    const time = 1_800_000_000_000;
    const digest = '563cbb9859fac37fb9d704c70618ef5febcdeda21891bedc75a390f2afa2a4b1';
    expect(await webhookSignature('fixture', time, body)).toBe(`t=${time},v1=${digest}`);
  });
});

describe('webhookMatches robustness', () => {
  it('never matches malformed stored webhooks', async () => {
    const { webhookMatches } = await import('./webhooks.js');
    const change = { event: 'issue.created' as const, teamIds: ['t'] };
    expect(webhookMatches({} as never, change)).toBe(false);
    expect(webhookMatches({ events: 'issue.created' } as never, change)).toBe(false);
    expect(webhookMatches({ events: ['issue.created'], teamIds: 't' } as never, change)).toBe(false);
    expect(webhookMatches({ events: ['issue.created'] }, change)).toBe(true);
  });
});
