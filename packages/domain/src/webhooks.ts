import { z } from 'zod';
import { idSchema, type Comment, type Issue, type Project } from './model.js';

export const WEBHOOK_EVENTS = [
  'issue.created', 'issue.updated', 'issue.deleted', 'issue.archived', 'comment.created', 'project.updated',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface Webhook {
  id: string;
  url: string;
  events: WebhookEvent[];
  teamIds?: string[];
  enabled: boolean;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  enabledAt: number;
  consecutiveFailures: number;
  disabledAt: number | null;
}

const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length)
  .refine((values) => new Set(values).size === values.length, 'Duplicate events');
const teamIds = z.array(idSchema).min(1).max(100)
  .refine((values) => new Set(values).size === values.length, 'Duplicate team IDs');

export const webhookCreateSchema = z.strictObject({
  url: z.url().max(2048).refine((url) => publicWebhookUrl(url) !== null, 'Use a public HTTPS webhook URL'),
  events,
  teamIds: teamIds.optional(),
});
export const webhookUpdateSchema = z.strictObject({
  enabled: z.boolean().optional(),
  events: events.optional(),
  teamIds: teamIds.nullable().optional(),
}).refine((input) => Object.keys(input).length !== 0, 'Supply at least one field to update');
export type WebhookCreate = z.infer<typeof webhookCreateSchema>;
export type WebhookUpdate = z.infer<typeof webhookUpdateSchema>;

const blockedV4: [number[], number][] = [
  [[0], 8], [[10], 8], [[100, 64], 10], [[127], 8], [[169, 254], 16], [[172, 16], 12],
  [[192, 0, 0], 24], [[192, 0, 2], 24], [[192, 88, 99], 24], [[192, 168], 16],
  [[198, 18], 15], [[198, 51, 100], 24], [[203, 0, 113], 24], [[224], 3],
  [[168, 63, 129, 16], 32], // Azure platform address
];
const ipv4Pattern = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;

function ipv4Number(octets: number[]) {
  return octets.reduce((value, octet, i) => value + octet * 256 ** (3 - i), 0);
}

/** Allow public unicast addresses only. DNS results must be actual IP literals. */
export function isPublicWebhookAddress(address: string): boolean {
  if (ipv4Pattern.test(address)) {
    const octets = address.split('.').map(Number);
    if (octets.some((n) => n > 255)) return false;
    const value = ipv4Number(octets);
    return !blockedV4.some(([network, bits]) => {
      const blockSize = 2 ** (32 - bits);
      return Math.floor(value / blockSize) === Math.floor(ipv4Number(network) / blockSize);
    });
  }
  if (!address.includes(':') || !/^[0-9a-f:.]+$/i.test(address)) return false;
  const canonical = URL.parse(`https://[${address}]`)?.hostname.slice(1, -1);
  if (!canonical) return false;
  // NAT64 (64:ff9b::/96): IPv6-only and some mobile networks reach every IPv4 site this way, so judge the IPv4 inside.
  const nat64 = /^64:ff9b::(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/.exec(canonical);
  if (nat64) {
    const [high, low] = [nat64[1] ?? '0', nat64[2]!].map((part) => Number.parseInt(part, 16));
    return isPublicWebhookAddress([high! >> 8, high! & 255, low! >> 8, low! & 255].join('.'));
  }
  const [first, second] = canonical.split(':').map((part) => Number.parseInt(part || '0', 16));
  // Require global unicast and exclude special assignments, documentation and 6to4.
  // This also excludes IPv4-mapped/compatible, local NAT64, loopback, ULA, link-local and multicast.
  return first! >= 0x2000 && first! <= 0x3fff
    && !(first === 0x2001 && (second! <= 0x1ff || second === 0xdb8))
    && first !== 0x2002 && !(first === 0x3fff && second! <= 0xfff);
}

export function publicWebhookUrl(input: string): URL | null {
  const authority = /^https:\/\/([^/?#]+)/i.exec(input)?.[1];
  if (!authority || authority.includes('@') || input.includes('\\')
    || Array.from(input).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return null;
  const url = URL.parse(input);
  if (!url || url.protocol !== 'https:' || (url.port && url.port !== '8443')) return null;
  const hostname = url.hostname.replace(/\.$/, '');
  if (hostname.startsWith('[')) return isPublicWebhookAddress(hostname.slice(1, -1)) ? url : null;
  if (ipv4Pattern.test(hostname)) return isPublicWebhookAddress(hostname) ? url : null;
  if (!hostname.includes('.') || hostname.length > 253
    || hostname.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i.test(hostname)) return null;
  url.hostname = hostname;
  return url;
}

export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
export const MAX_WEBHOOK_ATTEMPTS = 6;
export const WEBHOOK_FAILURE_LIMIT = 50;

export async function webhookSignature(secret: string, timestamp: number, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${body}`));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `t=${timestamp},v1=${hex}`;
}

const issueFields = [
  'teamId', 'identifier', 'title', 'description', 'type', 'statusId', 'statusCategory', 'priority',
  'assigneeIds', 'labelIds', 'projectId', 'milestoneId', 'cycleId', 'parentId', 'estimate',
  'startDate', 'dueDate', 'sortOrder', 'customFields', 'recurrence', 'archivedAt', 'deletedAt',
] as const satisfies readonly (keyof Issue)[];
const projectFields = [
  'name', 'key', 'description', 'icon', 'color', 'state', 'health', 'leadId', 'memberIds',
  'teamIds', 'startDate', 'targetDate', 'private', 'archivedAt',
] as const satisfies readonly (keyof Project)[];
const commentFields = ['authorId', 'body', 'createdAt'] as const satisfies readonly (keyof Comment)[];

function pick<T extends object>(value: Partial<T>, fields: readonly (keyof T)[]) {
  return Object.fromEntries(fields.map((field) => [field, value[field]]));
}

export interface WebhookChange {
  event: WebhookEvent;
  teamIds: string[];
  data: Record<string, unknown>;
}
type WebhookIssue = Partial<Issue> & { teamPrivate?: boolean };

export function issueWebhookChanges(id: string, before?: WebhookIssue, after?: WebhookIssue): WebhookChange[] {
  const issue = after ?? before;
  if (!issue?.teamId || issue.draft) return [];
  const events: WebhookEvent[] = [];
  if (!before || before.draft) events.push('issue.created');
  else if (!after || (after.deletedAt != null && before.deletedAt == null)) {
    // A hard delete of a previously trashed issue was already reported.
    if (after || before.deletedAt == null) events.push('issue.deleted');
  } else if (after.archivedAt != null && before.archivedAt == null) events.push('issue.archived');
  else if (before.teamPrivate !== after.teamPrivate
    || JSON.stringify(pick(before, issueFields)) !== JSON.stringify(pick(after, issueFields))) events.push('issue.updated');
  const data = { id, ...pick(issue, issueFields), teamPrivate: issue.teamPrivate !== false };
  return events.map((event) => ({ event, teamIds: [issue.teamId!], data }));
}

export function commentWebhookChange(id: string, issueId: string, issue: WebhookIssue, comment: Partial<Comment>): WebhookChange | null {
  if (!issue.teamId || issue.draft || comment.deletedAt != null) return null;
  return {
    event: 'comment.created', teamIds: [issue.teamId],
    data: { id, issueId, teamId: issue.teamId, teamPrivate: issue.teamPrivate !== false, ...pick(comment, commentFields) },
  };
}

export function projectWebhookChange(id: string, before: Partial<Project>, after: Partial<Project>): WebhookChange | null {
  const data = pick(after, projectFields);
  if (JSON.stringify(pick(before, projectFields)) === JSON.stringify(data)) return null;
  return { event: 'project.updated', teamIds: [...new Set([...(before.teamIds ?? []), ...(after.teamIds ?? [])])], data: { id, ...data } };
}

export function webhookMatches(hook: Partial<Pick<Webhook, 'events' | 'teamIds'>>, change: Pick<WebhookChange, 'event' | 'teamIds'>) {
  // Stored documents are untrusted input to the issue trigger: a malformed one never matches.
  if (!Array.isArray(hook.events) || !hook.events.includes(change.event)) return false;
  return webhookTeamMatches(hook.teamIds, change.teamIds);
}

export function webhookTeamMatches(filter: unknown, teamIds: readonly string[]) {
  if (filter == null) return true;
  return Array.isArray(filter) && filter.some((id: unknown) => typeof id === 'string' && teamIds.includes(id));
}

export function webhookBody(sourceEventId: string, workspaceId: string, occurredAt: number, change: Omit<WebhookChange, 'event'> & { event: WebhookEvent | 'automation.run' }): string {
  const envelope = { id: sourceEventId, event: change.event, workspaceId, occurredAt, data: change.data };
  const body = JSON.stringify(envelope);
  const encoder = new TextEncoder();
  if (encoder.encode(body).length <= MAX_WEBHOOK_BODY_BYTES) return body;
  const data = { ...change.data };
  delete data.description;
  delete data.body;
  const trimmed = JSON.stringify({ ...envelope, data, contentOmitted: true });
  if (encoder.encode(trimmed).length <= MAX_WEBHOOK_BODY_BYTES) return trimmed;
  // Keep identifiers and visibility even for legacy records with unexpectedly large fields.
  return JSON.stringify({
    ...envelope, data: { id: data.id, issueId: data.issueId, teamId: data.teamId, teamPrivate: data.teamPrivate },
    contentOmitted: true,
  });
}
