/**
 * Two-way sync with external trackers (Linear, Plane). Pure logic only: provider adapters and storage
 * live in functions/src/integrations. See docs/INTEGRATIONS.md.
 *
 * The merge is three-way per field. For every synced issue the server keeps a snapshot of the last values
 * both sides agreed on, in both representations (`local` = vBot values, `remote` = provider values). A side
 * "changed" a field when its current value differs from its half of the snapshot. That makes echoes of our
 * own writes no-ops, survives lossy conversions (Markdown ↔ HTML), and never overwrites a field that only
 * the other side touched.
 */
import { z } from 'zod';
import { idSchema, teamKeySchema, type Priority, type ProjectState, type StatusCategory } from './model.js';

export const INTEGRATION_PROVIDERS = ['linear', 'plane'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];
export const PROVIDER_LABEL: Record<IntegrationProvider, string> = { linear: 'Linear', plane: 'Plane' };

/** Upper bounds that keep documents and sync runs bounded. */
export const MAX_INTEGRATIONS_PER_WORKSPACE = 10;
export const MAX_LINKS_PER_INTEGRATION = 20;

// ---------------------------------------------------------------- stored records (client-readable parts)

/** `workspaces/{ws}/integrations/{id}`: admin-readable, server-written. Credentials live under `_server`. */
export interface Integration {
  id: string;
  provider: IntegrationProvider;
  /** Remote organization / workspace name shown in the UI. */
  name: string;
  /** The remote account that owns the API key; vBot writes appear as this account in the other tool. */
  account: { id: string; name: string; email: string | null };
  /** Plane only: workspace slug and API origin (Plane Cloud or a self-hosted instance). */
  workspaceSlug: string | null;
  baseUrl: string | null;
  status: 'active' | 'error';
  lastError: string | null;
  /** How vBot authenticates: a pasted API key, or "Connect with …" (OAuth; tokens refresh automatically). Absent = key. */
  auth?: 'key' | 'oauth';
  /** Plane: one workspace-wide webhook. Linear registers one per link (see IntegrationLink.webhook). */
  webhook?: 'active' | 'unavailable';
  links: Record<string, IntegrationLink>;
  /** Progress of "Import everything" (server-written). */
  migration?: IntegrationMigration;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export const MIGRATION_PHASES = ['issues', 'extras', 'files', 'projects', 'documents', 'done'] as const;
export type MigrationPhase = (typeof MIGRATION_PHASES)[number];
export const MIGRATION_PHASE_LABEL: Record<MigrationPhase, string> = {
  issues: 'Issues, archived history and comments', extras: 'Links, attachments and relations',
  files: 'Images and files in descriptions and comments', projects: 'Milestones, project updates and modules', documents: 'Documents and pages', done: 'Done',
};
export const MIGRATION_COUNTERS = ['issues', 'relations', 'links', 'files', 'milestones', 'updates', 'modules', 'documents'] as const;

/** "Import everything": a resumable background copy of all history from Linear/Plane into the linked teams. */
export interface IntegrationMigration {
  state: 'running' | 'done' | 'failed';
  phase: MigrationPhase;
  requestedBy: string;
  startedAt: number;
  finishedAt: number | null;
  updatedAt: number;
  counts: Partial<Record<(typeof MIGRATION_COUNTERS)[number], number>>;
  /** Items that could not be copied, with the reason (≤ 50 kept, `skippedTotal` counts all). */
  skipped: { what: string; reason: string }[];
  skippedTotal: number;
  lastError: string | null;
}

export const LINK_SCOPES = ['team', 'mine'] as const;
export type LinkScope = (typeof LINK_SCOPES)[number];

/** One remote team (Linear) or project (Plane) mirrored into one vBot team. */
export interface IntegrationLink {
  id: string;
  remoteId: string;
  remoteKey: string;
  remoteName: string;
  teamId: string;
  createdAt: number;
  lastSyncAt: number | null;
  lastError: string | null;
  /** Issues imported or updated from the remote side (running total). */
  pulled: number;
  /** Issue/comment writes sent to the remote side (running total). */
  pushed: number;
  /** True until the first full pass over the remote issues has finished. */
  importing: boolean;
  /**
   * `team` (default): every issue of the remote team/project — organization level, everyone's tickets.
   * `mine`: only issues assigned to `ownerUid` (their linked Linear/Plane account) — personal level.
   */
  scope?: LinkScope;
  ownerUid?: string;
  webhook: 'active' | 'unavailable' | 'none';
}

/** Denormalized onto synced issues (server-written; clients can't set it). */
export interface ExternalRef {
  provider: IntegrationProvider;
  integrationId: string;
  linkId: string;
  id: string;
  identifier: string | null;
  url: string | null;
}

/** Denormalized onto comments that came from or were sent to the remote side. */
export interface ExternalCommentRef {
  provider: IntegrationProvider;
  id: string;
  /** Display name of a remote author who isn't a vBot member. */
  authorName: string | null;
  /** Remote author id, so linking that person later re-attributes the comment. */
  authorRemoteId?: string | null;
}

/** How a remote person is matched to a vBot member: same email, set by an admin, or proven by the member signing in. */
export type PersonMatch = 'email' | 'admin' | 'self';

/** A Linear/Plane person and the vBot member they act as (listPeople). */
export interface IntegrationPerson { remoteUserId: string; name: string; email: string | null; uid: string | null; match: PersonMatch | null }

/** One of my linked accounts (myAccounts). */
export interface MyIntegrationAccount {
  integrationId: string; provider: IntegrationProvider; name: string;
  /** Remote accounts acting as me in this integration. */
  accounts: { remoteUserId: string; name: string; email: string | null; match: PersonMatch }[];
  /** Whether "Link my account" (sign in to the provider) is available. */
  canSelfLink: boolean;
}

// ---------------------------------------------------------------- callable input

const remoteIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);
const apiKeySchema = z.string().trim().min(8, 'Paste the full API key').max(512).regex(/^[\x21-\x7e]+$/, 'API keys contain no spaces');
const planeSlugSchema = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/, 'Workspace slug: letters, digits, - and _');

/** Plane API origin. Cloud by default; self-hosted instances must be public HTTPS origins (checked again server-side). */
export const planeBaseUrlSchema = z.string().trim().max(200).refine((v) => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash;
  } catch {
    return false;
  }
}, 'Use the https:// origin of your Plane instance, e.g. https://plane.example.com').transform((v) => new URL(v).origin);

export const PLANE_CLOUD_API = 'https://api.plane.so';

export const integrationActionSchema = z.union([
  z.object({ action: z.literal('connect'), workspaceId: idSchema, provider: z.literal('linear'), apiKey: apiKeySchema }),
  z.object({
    action: z.literal('connect'), workspaceId: idSchema, provider: z.literal('plane'), apiKey: apiKeySchema,
    workspaceSlug: planeSlugSchema, baseUrl: planeBaseUrlSchema.default(PLANE_CLOUD_API),
  }),
  z.object({ action: z.literal('updateKey'), workspaceId: idSchema, integrationId: idSchema, apiKey: apiKeySchema }),
  z.object({ action: z.literal('listRemoteTeams'), workspaceId: idSchema, integrationId: idSchema }),
  z.object({
    action: z.literal('link'), workspaceId: idSchema, integrationId: idSchema, remoteId: z.string().min(1).max(128),
    teamKey: teamKeySchema, teamName: z.string().trim().min(1).max(80), private: z.boolean().default(false),
    scope: z.enum(LINK_SCOPES).default('team'),
  }),
  z.object({ action: z.literal('unlink'), workspaceId: idSchema, integrationId: idSchema, linkId: idSchema }),
  z.object({ action: z.literal('sync'), workspaceId: idSchema, integrationId: idSchema, linkId: idSchema.optional() }),
  z.object({ action: z.literal('disconnect'), workspaceId: idSchema, integrationId: idSchema }),
  z.object({ action: z.literal('migrate'), workspaceId: idSchema, integrationId: idSchema }),
  /** Which providers offer one-click "Connect with …" on this server. */
  z.object({ action: z.literal('oauthOptions'), workspaceId: idSchema }),
  /** Starts "Connect with …": returns the provider's consent URL. With integrationId, reconnects that integration. */
  z.object({ action: z.literal('oauthStart'), workspaceId: idSchema, provider: z.literal('linear'), integrationId: idSchema.optional() }),
  z.object({ action: z.literal('oauthStart'), workspaceId: idSchema, provider: z.literal('plane'), integrationId: idSchema.optional() }),
  /** "Connect with Git": GitHub sign-in, then (`?github=<id>`) the repositories to pick from. Needs agents.manage. */
  z.object({ action: z.literal('githubStart'), workspaceId: idSchema }),
  z.object({ action: z.literal('githubRepos'), workspaceId: idSchema, finishId: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/) }),
  // People: link Linear/Plane accounts (any email) to vBot users.
  /** Admin: remote people with who they're matched to. */
  z.object({ action: z.literal('listPeople'), workspaceId: idSchema, integrationId: idSchema }),
  /** Admin: match a remote person to a vBot member (uid), or clear the match (null). */
  z.object({ action: z.literal('setPerson'), workspaceId: idSchema, integrationId: idSchema, remoteUserId: remoteIdSchema, uid: idSchema.nullable() }),
  /** Any member: the workspace's integrations and the accounts linked to me. */
  z.object({ action: z.literal('myAccounts'), workspaceId: idSchema }),
  /** Any member: prove an account by signing in to the provider ("Link my Linear account"). */
  z.object({ action: z.literal('linkMeStart'), workspaceId: idSchema, integrationId: idSchema }),
  z.object({ action: z.literal('unlinkMe'), workspaceId: idSchema, integrationId: idSchema, remoteUserId: remoteIdSchema }),
  // Projects
  /** Creates this vBot project in Linear (Projects tab) and keeps it synced. `teamId` must be a vBot team linked to that integration (added to the project). */
  z.object({ action: z.literal('pushProject'), workspaceId: idSchema, projectId: idSchema, integrationId: idSchema, teamId: idSchema }),
  /** Creates a new Linear team / Plane project and links it to a new vBot team. */
  z.object({
    action: z.literal('createRemoteTeam'), workspaceId: idSchema, integrationId: idSchema, name: z.string().trim().min(1).max(80),
    teamKey: teamKeySchema, private: z.boolean().default(false), scope: z.enum(LINK_SCOPES).default('team'),
  }),
  /** Links every remote team / project that isn't linked yet (keys suggested automatically). */
  z.object({ action: z.literal('linkAll'), workspaceId: idSchema, integrationId: idSchema, scope: z.enum(LINK_SCOPES).default('team') }),
  /** Completes "Connect with …" after the provider sent the browser back (`?oauth=<id>`). */
  z.object({ action: z.literal('oauthFinish'), workspaceId: idSchema, finishId: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/) }),
]);

/** Plane OAuth scopes vBot requests (Plane Cloud). */
export const PLANE_OAUTH_SCOPES = [
  'profile:read', 'workspaces:read', 'workspaces.members:read', 'projects:read', 'projects:write', 'projects.members:read',
  'projects.states:read', 'projects.labels:read', 'projects.work_items:read', 'projects.work_items:write',
  'projects.work_items.comments:read', 'projects.work_items.comments:write',
] as const;

/** Where people create API keys (the manual alternative to "Connect with …"). */
export function apiKeyHelpUrl(provider: IntegrationProvider): string | null {
  if (provider === 'linear') return 'https://linear.app/settings/account/security';
  return null; // Plane: Profile settings → Personal Access Tokens (no stable URL documented)
}
export type IntegrationAction = z.input<typeof integrationActionSchema>;

/** Suggests a free vBot team key for a remote key, e.g. "ENG" → "ENG", or "LENG" when ENG is taken. */
export function suggestTeamKey(remoteKey: string, taken: Iterable<string>, provider: IntegrationProvider): string {
  const used = new Set(taken);
  const base = remoteKey.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, 6);
  const prefix = provider === 'linear' ? 'L' : 'P';
  const candidates = [base, (prefix + base).slice(0, 6), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => base.slice(0, 5) + n)];
  for (const c of candidates) if (teamKeySchema.safeParse(c).success && !used.has(c)) return c;
  for (let n = 2; n < 1000; n++) {
    const c = `${prefix}X${n}`.slice(0, 6);
    if (!used.has(c)) return c;
  }
  return `${prefix}XX`;
}

// ---------------------------------------------------------------- value mapping

export const LINEAR_STATE_TYPES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const;

/** Linear state types match vBot categories. Triage (vBot has none) and unknown types fall back to backlog. */
export function linearStateCategory(type: string): StatusCategory {
  return type !== 'triage' && (LINEAR_STATE_TYPES as readonly string[]).includes(type) ? (type as StatusCategory) : 'backlog';
}

/** Plane state groups: backlog, unstarted, started, completed, cancelled, triage. */
export function planeStateCategory(group: string): StatusCategory {
  if (group === 'cancelled') return 'canceled';
  return linearStateCategory(group);
}

const PLANE_PRIORITY = ['none', 'urgent', 'high', 'medium', 'low'] as const;
export type PlanePriority = (typeof PLANE_PRIORITY)[number];

export function planePriorityToLocal(p: string | null | undefined): Priority {
  const i = PLANE_PRIORITY.indexOf((p ?? 'none') as PlanePriority);
  return (i < 0 ? 0 : i) as Priority;
}

export function localPriorityToPlane(p: Priority): PlanePriority {
  return PLANE_PRIORITY[p] ?? 'none';
}

/** Linear priorities use vBot's scale (0 none, 1 urgent … 4 low); clamp anything unexpected. */
export function linearPriorityToLocal(p: number | null | undefined): Priority {
  const n = Math.round(Number(p ?? 0));
  return (n >= 0 && n <= 4 ? n : 0) as Priority;
}

/** Linear estimates are integers; vBot allows 0–1000 with decimals. */
export function localEstimateToLinear(e: number | null): number | null {
  return e == null ? null : Math.max(0, Math.round(e));
}

/** Deterministic, rules-safe document id for remote entities mirrored into a link (statuses, labels). */
export function mirroredId(linkId: string, remoteId: string): string {
  return `${linkId}_${remoteId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100)}`;
}

/** The remote id of a mirrored status/label, or null when the local record isn't from this link. */
export function remoteIdOf(linkId: string, localId: string): string | null {
  return localId.startsWith(`${linkId}_`) ? localId.slice(linkId.length + 1) || null : null;
}

// ---------------------------------------------------------------- three-way merge

export const SYNC_FIELDS = [
  'title', 'description', 'status', 'priority', 'assignees', 'labels', 'dueDate', 'startDate', 'estimate', 'parent', 'archived', 'project',
] as const;
/** Fields synced between vBot projects and Linear Projects (the Projects tab). */
export const PROJECT_SYNC_FIELDS = ['name', 'description', 'projectState', 'lead', 'startDate', 'targetDate', 'teams'] as const;
export type SyncField = (typeof SYNC_FIELDS)[number] | (typeof PROJECT_SYNC_FIELDS)[number];
export const SET_FIELDS: ReadonlySet<SyncField> = new Set(['assignees', 'labels', 'teams']);

/** Linear project status types (ProjectStatusType) ↔ vBot project states. */
export const LINEAR_PROJECT_STATUS_TYPES = ['backlog', 'planned', 'started', 'paused', 'completed', 'canceled'] as const;
export function linearProjectStateToLocal(type: string): ProjectState {
  switch (type) {
    case 'started': return 'active';
    case 'paused': return 'paused';
    case 'completed': return 'completed';
    case 'canceled': return 'canceled';
    default: return 'planned'; // backlog, planned
  }
}
/** Preferred Linear status types for a vBot state, best first (Linear may have retired "paused"). */
export function localProjectStateToLinear(state: ProjectState): string[] {
  switch (state) {
    case 'active': return ['started'];
    case 'paused': return ['paused', 'started'];
    case 'completed': return ['completed'];
    case 'canceled': return ['canceled'];
    default: return ['planned', 'backlog'];
  }
}

/** Denormalized onto synced projects (server-written; clients can't set or change it). */
export interface ExternalProjectRef { provider: IntegrationProvider; integrationId: string; id: string; url: string | null }

export type SyncValue = string | number | boolean | null | string[];
export type FieldValues = Partial<Record<SyncField, SyncValue>>;

export interface SyncSnapshot {
  local: FieldValues;
  remote: FieldValues;
}

/**
 * Translates between representations. Scalars map whole values; set fields (assignees, labels) map one
 * id at a time. Returning `undefined` means "can't be resolved right now" (e.g. a parent that hasn't been
 * imported yet): the field is skipped and its snapshot is left alone, so a later run retries it.
 */
export interface SyncMapper {
  toLocal(field: SyncField, remote: SyncValue): SyncValue | undefined;
  toRemote(field: SyncField, local: SyncValue): SyncValue | undefined;
  /** For set fields: remote id → local id (and back). */
  idToLocal(field: SyncField, remoteId: string): string | undefined;
  idToRemote(field: SyncField, localId: string): string | undefined;
  /** Values are compared and stored through this (e.g. hashes for long text). Defaults to identity. */
  fingerprint?(side: 'local' | 'remote', field: SyncField, value: SyncValue): SyncValue;
}

const norm = (v: SyncValue | undefined): string => JSON.stringify(Array.isArray(v) ? [...v].sort() : v ?? null);
export const sameValue = (a: SyncValue | undefined, b: SyncValue | undefined) => norm(a) === norm(b);
const asList = (v: SyncValue | undefined): string[] => (Array.isArray(v) ? v : []);
const fp = (m: SyncMapper, side: 'local' | 'remote', f: SyncField, v: SyncValue) => (m.fingerprint ? m.fingerprint(side, f, v) : v);

/** Applies a set delta (what was added/removed on one side since the snapshot) onto the other side's set. */
function applySetDelta(
  target: string[], before: string[], after: string[], translate: (id: string) => string | undefined,
): string[] {
  const added = after.filter((x) => !before.includes(x)).map(translate).filter((x): x is string => x !== undefined);
  const removed = new Set(before.filter((x) => !after.includes(x)).map(translate).filter((x): x is string => x !== undefined));
  return [...new Set([...target.filter((x) => !removed.has(x)), ...added])];
}

export interface InboundResult {
  /** Local field values to write (only changed fields). */
  patch: FieldValues;
  snapshot: SyncSnapshot;
  /** Fields where both sides changed since the last sync and the remote change won. */
  conflicts: SyncField[];
}

/**
 * Remote → local. `localNewer` decides true conflicts (both sides changed the same field): when the local
 * edit is newer it is kept and pushed later; otherwise the remote value wins.
 */
export function mergeInbound(
  fields: readonly SyncField[], remote: FieldValues, local: FieldValues, snap: SyncSnapshot | null,
  mapper: SyncMapper, localNewer = false,
): InboundResult {
  const patch: FieldValues = {};
  const conflicts: SyncField[] = [];
  const next: SyncSnapshot = { local: { ...snap?.local }, remote: { ...snap?.remote } };
  for (const f of fields) {
    const r = remote[f];
    if (r === undefined) continue;
    const rFp = fp(mapper, 'remote', f, r);
    const known = snap !== null && f in snap.remote;
    if (known && sameValue(rFp, snap.remote[f])) continue; // the remote side didn't change this field
    const l = local[f] ?? null;
    const localChanged = known && f in snap.local && !sameValue(fp(mapper, 'local', f, l), snap.local[f]);
    let value: SyncValue | undefined;
    if (SET_FIELDS.has(f)) {
      const translate = (id: string) => mapper.idToLocal(f, id);
      value = known
        ? applySetDelta(asList(l), asList(snap.remote[f]), asList(r), translate)
        : asList(r).map(translate).filter((x): x is string => x !== undefined);
    } else {
      value = mapper.toLocal(f, r);
      if (value === undefined) continue;
    }
    if (localChanged && !SET_FIELDS.has(f)) {
      if (localNewer) { // keep the local edit; remember the remote value so the push overwrites it knowingly
        next.remote[f] = rFp;
        continue;
      }
      conflicts.push(f);
    }
    if (!sameValue(value, l)) patch[f] = value;
    next.local[f] = fp(mapper, 'local', f, value);
    next.remote[f] = rFp;
  }
  return { patch, snapshot: next, conflicts };
}

export interface OutboundPlan {
  /** Remote values to send (only fields changed locally and representable remotely). */
  patch: FieldValues;
  /** Local values the patch was computed from; recorded into the snapshot after the remote write succeeds. */
  sent: FieldValues;
  /** Fields changed locally that the remote side can't represent (e.g. an unmapped status). */
  skipped: SyncField[];
}

/** Local → remote: what to send for fields changed locally since the snapshot. */
export function planOutbound(fields: readonly SyncField[], local: FieldValues, snap: SyncSnapshot | null, mapper: SyncMapper): OutboundPlan {
  const patch: FieldValues = {};
  const sent: FieldValues = {};
  const skipped: SyncField[] = [];
  for (const f of fields) {
    const l = local[f] ?? null;
    if (snap && f in snap.local && sameValue(fp(mapper, 'local', f, l), snap.local[f])) continue;
    // A field this item has never synced (e.g. one added to sync later): an empty local value says nothing,
    // and pushing it would wipe the remote value. The next pull records the baseline.
    if (snap && !(f in snap.local) && (l === null || l === '' || (Array.isArray(l) && !l.length))) continue;
    let value: SyncValue | undefined;
    if (SET_FIELDS.has(f)) {
      const translate = (id: string) => mapper.idToRemote(f, id);
      const before = snap && f in snap.local ? asList(snap.local[f]) : [];
      const base = snap && f in snap.remote ? asList(snap.remote[f]) : [];
      value = applySetDelta(base, before, asList(l), translate);
    } else {
      value = mapper.toRemote(f, l);
    }
    if (value === undefined) {
      skipped.push(f);
      continue;
    }
    patch[f] = value;
    sent[f] = l;
  }
  return { patch, sent, skipped };
}

/** Records a successful push: `sent` local values and the remote values the provider now reports. */
export function snapshotAfterPush(snap: SyncSnapshot | null, plan: OutboundPlan, remoteAfter: FieldValues, mapper: SyncMapper): SyncSnapshot {
  const next: SyncSnapshot = { local: { ...snap?.local }, remote: { ...snap?.remote } };
  for (const f of Object.keys(plan.sent) as SyncField[]) {
    next.local[f] = fp(mapper, 'local', f, plan.sent[f]!);
    const r = remoteAfter[f] !== undefined ? remoteAfter[f]! : plan.patch[f]!;
    next.remote[f] = fp(mapper, 'remote', f, r);
  }
  return next;
}

/** A full snapshot for an issue whose two sides were just created from one another. */
export function initialSnapshot(fields: readonly SyncField[], local: FieldValues, remote: FieldValues, mapper: SyncMapper): SyncSnapshot {
  const snap: SyncSnapshot = { local: {}, remote: {} };
  for (const f of fields) {
    if (remote[f] === undefined) continue;
    snap.local[f] = fp(mapper, 'local', f, local[f] ?? null);
    snap.remote[f] = fp(mapper, 'remote', f, remote[f]!);
  }
  return snap;
}

/** Comment author line added to comments sent by vBot members other than the API key's owner. */
export function attributedCommentBody(authorName: string | null, body: string): string {
  return authorName ? `**${authorName.replace(/[*_`[\]]/g, '')}** (via vBot):\n\n${body}` : body;
}

/**
 * URLs in a Markdown body (links, images, autolinks and bare URLs), de-duplicated, in order. Used to find
 * provider-hosted files to copy into vBot.
 */
export function extractUrls(md: string, max = 50): string[] {
  const out = new Set<string>();
  const re = /\bhttps:\/\/[^\s<>()"'`\]]+/g;
  for (const m of md.matchAll(re)) {
    out.add(m[0].replace(/[.,;:!?*_]+$/, ''));
    if (out.size >= max) break;
  }
  return [...out];
}
