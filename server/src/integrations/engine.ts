/**
 * Two-way sync engine. Every unit of work is "sync one issue": pull its remote state, merge it into vBot
 * (three-way, packages/domain/src/integrations.ts), push vBot changes back, then reconcile comments.
 *
 * Concurrency: each issue has a lease lock in its sync state doc. Callers that find the lock held record
 * what they wanted (push / pull / comments) and return; the holder loops until no work is left. Failed
 * work stays `pending` and the scheduler retries it with backoff. Writes vBot makes because of the remote
 * side carry `lastVia: 'integration'`, and the triggers ignore those, so nothing echoes back.
 */
import { randomUUID } from 'node:crypto';
import { FieldValue, type DocumentReference } from '@yg/localdb/admin';
import {
  attributedCommentBody, buildSearchTokens, createIssueInput, keyBetween, mergeInbound, mirroredId, planOutbound,
  remoteIdOf, snapshotAfterPush, statusTransitionPatch, initialSnapshot,
  type ExternalRef, type FieldValues, type Integration, type IntegrationLink, type Issue, type Priority, type SyncMapper,
  type SyncSnapshot, type WorkflowStatus,
} from '@yg/domain';
import { isWorkspacePaused } from '../core/authz.js';
import { db, now } from '../core/admin.js';
import { newIssueRecord } from '../services/issues.js';
import { sha256 } from './crypto.js';
import { credentialFor } from './oauth.js';
import { explicitPeople, resolvePeople } from './people.js';
import { ensureRemoteProject, projectContextFrom } from './projects.js';
import { providerFactory } from './providers/index.js';
import { ProviderError, type Provider, type ProviderLink, type RemoteIssue, type RemoteUser } from './providers/types.js';
import {
  cursorRef, integrationRef, integrationsCol, metaRef, secretRef, syncStateRef,
  type CommentState, type StoredCursor, type StoredSecret, type SyncState,
} from './store.js';

const LEASE_MS = 90_000;
/** Re-read a little before the last cursor: remote clocks and indexing lag. Re-processing is a no-op. */
const OVERLAP_MS = 2 * 60_000;
const META_TTL_MS = 30 * 60_000;
const MAX_LOOPS = 4;

type Needs = SyncState['needs'];

// ---------------------------------------------------------------- context

export interface Maps {
  statuses: Map<string, WorkflowStatus>;
  labels: Set<string>;
  userToMember: Map<string, string>;
  memberToUser: Map<string, string>;
  memberName: Map<string, string>;
  memberPhoto: Map<string, string>;
  /** vBot member who owns the API key (their comments go out without an attribution line). */
  ownerMember: string | null;
  /** Synced projects of this integration: remote project id ↔ vBot project id. */
  projectToLocal: Map<string, string>;
  projectToRemote: Map<string, string>;
}

export interface LinkContext {
  ws: string;
  integration: Integration;
  link: IntegrationLink;
  provider: Provider;
  pl: ProviderLink;
  maps(): Promise<Maps>;
  invalidateMaps(): void;
  stats: { pulled: number; pushed: number };
  /** Running bottom-of-list sort key for imports in this run. */
  sortKey?: string | null;
}

export interface LoadedIntegration { integration: Integration; provider: Provider }

/** Null when the integration is gone or this process can't serve its provider. */
export async function loadIntegration(ws: string, integrationId: string): Promise<LoadedIntegration | null> {
  const snap = await integrationRef(ws, integrationId).get();
  if (!snap.exists || await isWorkspacePaused(ws)) return null; // paused: nothing syncs
  const integration = { ...(snap.data() as Integration), id: snap.id };
  const factory = providerFactory(integration.provider);
  if (!factory) return null;
  const secret = (await secretRef(integrationId).get()).data() as StoredSecret | undefined;
  if (!secret || secret.workspaceId !== ws) return null;
  return { integration, provider: factory(integration, await credentialFor(ws, integration, secret)) };
}

export function linkContext(ws: string, loaded: LoadedIntegration, linkId: string): LinkContext | null {
  const link = loaded.integration.links?.[linkId];
  if (!link) return null;
  let maps: Promise<Maps> | null = null;
  const ctx: LinkContext = {
    ws, integration: loaded.integration, link, provider: loaded.provider,
    pl: { remoteId: link.remoteId, remoteKey: link.remoteKey },
    maps: () => (maps ??= loadMaps(ctx)),
    invalidateMaps: () => { maps = null; },
    stats: { pulled: 0, pushed: 0 },
  };
  return ctx;
}

async function loadMaps(ctx: LinkContext): Promise<Maps> {
  const wsRef = db.collection('workspaces').doc(ctx.ws);
  const [statuses, labels, members, users, explicit, projects] = await Promise.all([
    wsRef.collection('statuses').where('teamId', '==', ctx.link.teamId).limit(200).get(),
    wsRef.collection('labels').where('teamId', '==', ctx.link.teamId).limit(500).get(),
    wsRef.collection('members').limit(1000).get(),
    remoteUsers(ctx),
    explicitPeople(ctx.ws, ctx.integration.id),
    wsRef.collection('projects').where('external.integrationId', '==', ctx.integration.id).limit(500).get(),
  ]);
  const projectToLocal = new Map<string, string>();
  const projectToRemote = new Map<string, string>();
  for (const p of projects.docs) {
    const remoteId = (p.get('external') as { id?: string } | undefined)?.id;
    if (remoteId) { projectToLocal.set(remoteId, p.id); projectToRemote.set(p.id, remoteId); }
  }
  const byEmail = new Map<string, string>();
  const active = new Set<string>();
  const memberName = new Map<string, string>();
  const memberPhoto = new Map<string, string>();
  for (const m of members.docs) {
    if (m.get('deactivated')) continue;
    active.add(m.id);
    const email = String(m.get('email') ?? '').toLowerCase();
    if (email) byEmail.set(email, m.id);
    memberName.set(m.id, String(m.get('displayName') ?? 'Member'));
    if (typeof m.get('photoURL') === 'string') memberPhoto.set(m.id, m.get('photoURL') as string);
  }
  // Explicit links (other emails) first, then same-email matches (people.ts).
  const { userToMember, memberToUser } = resolvePeople(users, explicit, active, byEmail);
  const ownerEmail = ctx.integration.account?.email?.toLowerCase();
  const ownerLinked = ctx.integration.account?.id ? userToMember.get(ctx.integration.account.id) : undefined;
  return {
    statuses: new Map(statuses.docs.map((d) => [d.id, { ...(d.data() as WorkflowStatus), id: d.id }])),
    labels: new Set(labels.docs.map((d) => d.id)),
    userToMember, memberToUser, memberName, memberPhoto,
    ownerMember: ownerLinked ?? (ownerEmail ? byEmail.get(ownerEmail) ?? null : null),
    projectToLocal, projectToRemote,
  };
}

async function remoteUsers(ctx: LinkContext, force = false): Promise<RemoteUser[]> {
  const ref = metaRef(ctx.integration.id);
  const cached = (await ref.get()).data() as { users?: RemoteUser[]; fetchedAt?: number } | undefined;
  if (!force && cached?.users && now() - (cached.fetchedAt ?? 0) < META_TTL_MS) return cached.users;
  const users = (await ctx.provider.listUsers()).slice(0, 2000);
  await ref.set({ workspaceId: ctx.ws, users, fetchedAt: now() });
  return users;
}

/** Mirrors the remote team's workflow states and labels into the vBot team (deterministic ids). */
export async function syncMeta(ctx: LinkContext): Promise<void> {
  const { states, labels } = await ctx.provider.teamMeta(ctx.pl);
  const wsRef = db.collection('workspaces').doc(ctx.ws);
  const statusRefs = states.slice(0, 100).map((s) => wsRef.collection('statuses').doc(mirroredId(ctx.link.id, s.id)));
  const existing = statusRefs.length ? await db.getAll(...statusRefs) : [];
  const writes: [DocumentReference, Record<string, unknown>][] = [];
  states.slice(0, 100).forEach((s, i) => {
    const ref = statusRefs[i]!;
    const base = { name: s.name.trim().slice(0, 60) || 'Status', color: /^#[0-9a-fA-F]{6}$/.test(s.color) ? s.color : '#8B8D98', position: s.position };
    // Issues store a copy of their status category, so it is fixed once the status exists.
    writes.push([ref, existing[i]?.exists ? base : { ...base, id: ref.id, teamId: ctx.link.teamId, category: s.category, description: '' }]);
  });
  for (const l of labels.slice(0, 250)) {
    const ref = wsRef.collection('labels').doc(mirroredId(ctx.link.id, l.id));
    writes.push([ref, { id: ref.id, name: l.name.trim().slice(0, 60) || 'Label', color: /^#[0-9a-fA-F]{6}$/.test(l.color) ? l.color : '#8B8D98', teamId: ctx.link.teamId, parentId: null, createdAt: now() }]);
  }
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    for (const [ref, data] of writes.slice(i, i + 400)) batch.set(ref, data, { merge: true });
    await batch.commit();
  }
  await remoteUsers(ctx, true);
  await cursorRef(ctx.integration.id, ctx.link.id).set({ metaAt: now() }, { merge: true });
  ctx.invalidateMaps();
}

// ---------------------------------------------------------------- mapping

function localValues(i: Issue): FieldValues {
  return {
    title: i.title, description: i.description ?? '', status: i.statusId, priority: i.priority,
    assignees: [...(i.assigneeIds ?? [])], labels: [...(i.labelIds ?? [])], dueDate: i.dueDate ?? null,
    startDate: i.startDate ?? null, estimate: i.estimate ?? null, parent: i.parentId ?? null,
    archived: i.archivedAt != null || i.deletedAt != null, project: i.projectId ?? null,
  };
}

export async function findLocalByRemote(ws: string, remoteId: string): Promise<string | null> {
  const q = await db.collection(`workspaces/${ws}/issues`).where('external.id', '==', remoteId).limit(1).get();
  return q.docs[0]?.id ?? null;
}

async function remoteIdOfLocal(ctx: LinkContext, localId: string): Promise<string | null> {
  const s = await db.doc(`workspaces/${ctx.ws}/issues/${localId}`).get();
  const ext = s.get('external') as ExternalRef | undefined;
  return ext && ext.integrationId === ctx.integration.id ? ext.id : null;
}

async function buildMapper(
  ctx: LinkContext, remoteParent: unknown, localParent: unknown, remoteProject?: unknown, localProject?: string | null,
): Promise<SyncMapper> {
  const maps = await ctx.maps();
  if (typeof remoteProject === 'string' && !maps.projectToLocal.has(remoteProject)) {
    // The issue is in a Linear project vBot hasn't imported yet: import it now so the issue lands in it.
    const pctx = projectContextFrom(ctx.ws, { integration: ctx.integration, provider: ctx.provider }, maps);
    if (pctx) await ensureRemoteProject(pctx, remoteProject).catch((e: unknown) => console.warn('Project import failed', errorMessage(e)));
  }
  const parentToLocal = new Map<string, string>();
  const parentToRemote = new Map<string, string>();
  if (typeof remoteParent === 'string') {
    const id = await findLocalByRemote(ctx.ws, remoteParent);
    if (id) parentToLocal.set(remoteParent, id);
  }
  if (typeof localParent === 'string') {
    const id = await remoteIdOfLocal(ctx, localParent);
    if (id) parentToRemote.set(localParent, id);
  }
  const linkId = ctx.link.id;
  return {
    toLocal(f, v) {
      switch (f) {
        case 'description': return ctx.provider.toMarkdown(String(v ?? '')).slice(0, 100_000);
        case 'title': return String(v ?? '').trim().slice(0, 255) || 'Untitled';
        case 'status': {
          if (typeof v !== 'string') return undefined;
          const id = mirroredId(linkId, v);
          return maps.statuses.has(id) ? id : undefined;
        }
        case 'estimate': return v == null ? null : Math.min(1000, Math.max(0, Number(v) || 0));
        case 'parent': return v === null ? null : parentToLocal.get(String(v));
        // Only projects synced through this integration map; others are left alone until imported.
        // Remote "no project" doesn't clear a YG-only project (one that isn't synced with this integration).
        case 'project': return v === null ? (localProject && !maps.projectToRemote.has(localProject) ? undefined : null) : maps.projectToLocal.get(String(v));
        default: return v;
      }
    },
    toRemote(f, v) {
      switch (f) {
        case 'description': return ctx.provider.fromMarkdown(String(v ?? ''));
        case 'status': return typeof v === 'string' ? remoteIdOf(linkId, v) ?? undefined : undefined;
        case 'parent': return v === null ? null : parentToRemote.get(String(v));
        case 'project': return v === null ? null : maps.projectToRemote.get(String(v));
        default: return v;
      }
    },
    idToLocal(f, id) {
      if (f === 'assignees') return maps.userToMember.get(id);
      const local = mirroredId(linkId, id);
      return maps.labels.has(local) ? local : undefined;
    },
    idToRemote(f, id) {
      if (f === 'assignees') return maps.memberToUser.get(id);
      return remoteIdOf(linkId, id) ?? undefined;
    },
    fingerprint: (_side, f, v) => (f === 'description' ? sha256(String(v ?? '')) : v),
  };
}

/** Local field patch → database update for the issue. */
function issueUpdate(issue: Issue, patch: FieldValues, maps: Maps, provider: string, t: number): Record<string, unknown> {
  const u: Record<string, unknown> = {};
  if (patch.title !== undefined) {
    u.title = String(patch.title);
    u.searchTokens = buildSearchTokens(String(patch.title), issue.identifier);
  }
  if (patch.description !== undefined) u.description = String(patch.description);
  if (typeof patch.status === 'string') {
    const s = maps.statuses.get(patch.status);
    if (s && s.id !== issue.statusId) Object.assign(u, { statusId: s.id, ...statusTransitionPatch(issue, s.category, t) });
  }
  if (patch.priority !== undefined) u.priority = patch.priority as Priority;
  if (patch.assignees !== undefined) {
    u.assigneeIds = (patch.assignees as string[]).slice(0, 10);
    u.subscriberIds = [...new Set([...(issue.subscriberIds ?? []), ...(u.assigneeIds as string[])])].slice(0, 100);
  }
  if (patch.labels !== undefined) u.labelIds = (patch.labels as string[]).slice(0, 30);
  if (patch.dueDate !== undefined) u.dueDate = patch.dueDate;
  if (patch.startDate !== undefined) u.startDate = patch.startDate;
  if (patch.estimate !== undefined) u.estimate = patch.estimate;
  if (patch.parent !== undefined) u.parentId = patch.parent === issue.id ? null : patch.parent;
  if (patch.project !== undefined && patch.project !== issue.projectId) Object.assign(u, { projectId: patch.project, milestoneId: null });
  if (patch.archived !== undefined) {
    if (patch.archived) u.archivedAt = issue.archivedAt ?? t;
    else Object.assign(u, { archivedAt: null, deletedAt: null });
  }
  if (Object.keys(u).length) Object.assign(u, { updatedAt: t, lastActorId: provider, lastVia: 'integration' });
  return u;
}

function externalRef(ctx: LinkContext, remote: { id: string; identifier: string | null; url: string | null }): ExternalRef {
  return { provider: ctx.integration.provider, integrationId: ctx.integration.id, linkId: ctx.link.id, id: remote.id, identifier: remote.identifier, url: remote.url };
}

// ---------------------------------------------------------------- locking

const hasNeeds = (n: Needs | undefined) => Boolean(n && (n.push || n.pull || n.comments));
const mergeNeeds = (a: Needs | undefined, b: Needs | undefined): Needs => ({
  ...(a?.push || b?.push ? { push: true } : {}), ...(a?.pull || b?.pull ? { pull: true } : {}), ...(a?.comments || b?.comments ? { comments: true } : {}),
});

async function acquire(ctx: LinkContext, issueId: string, needs: Needs): Promise<{ lockId: string; needs: Needs } | null> {
  const ref = syncStateRef(ctx.ws, issueId);
  const lockId = randomUUID();
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const d = s.data() as SyncState | undefined;
    const t = now();
    if (d && d.lockUntil > t) {
      tx.update(ref, { needs: mergeNeeds(d.needs, needs), pending: true, updatedAt: t });
      return null;
    }
    const all = mergeNeeds(d?.needs, needs);
    if (d) tx.update(ref, { lockUntil: t + LEASE_MS, lockId, needs: {}, pending: false, updatedAt: t });
    else {
      const fresh: SyncState = {
        workspaceId: ctx.ws, issueId, integrationId: ctx.integration.id, linkId: ctx.link.id, remoteId: null, linked: false,
        snapshot: null, remoteUpdatedAt: 0, comments: {}, lockUntil: t + LEASE_MS, lockId, needs: {}, pending: false,
        retryAt: 0, attempts: 0, lastError: null, updatedAt: t,
      };
      tx.set(ref, fresh);
    }
    return { lockId, needs: all };
  });
}

/** Takes work queued while we held the lock, or releases it. */
async function nextOrRelease(ref: DocumentReference, lockId: string): Promise<Needs | null> {
  return db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() as SyncState | undefined;
    if (!d || d.lockId !== lockId) return null;
    if (hasNeeds(d.needs)) {
      tx.update(ref, { needs: {}, lockUntil: now() + LEASE_MS, pending: false });
      return d.needs;
    }
    tx.update(ref, { lockUntil: 0, lockId: null, pending: false, attempts: 0, lastError: null, retryAt: 0 });
    return null;
  });
}

async function fail(ctx: LinkContext, ref: DocumentReference, lockId: string, needs: Needs, error: unknown) {
  const message = errorMessage(error);
  await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data() as SyncState | undefined;
    if (!d || d.lockId !== lockId) return;
    const attempts = (d.attempts ?? 0) + 1;
    const backoff = error instanceof ProviderError && error.retryAfterMs ? error.retryAfterMs : Math.min(3_600_000, 30_000 * 2 ** Math.min(attempts, 7));
    tx.update(ref, { lockUntil: 0, lockId: null, needs: mergeNeeds(d.needs, needs), pending: true, retryAt: now() + backoff, attempts, lastError: message });
  });
  await reportError(ctx, error);
}

export function errorMessage(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof Error && error.name === 'TransportError') return error.message;
  return 'Sync failed unexpectedly';
}

/** Surfaces failures to admins: bad credentials pause the integration; other errors show on the link. */
export async function reportError(ctx: LinkContext, error: unknown): Promise<void> {
  if (!(error instanceof ProviderError && error.rateLimited)) console.error('Integration sync failed', ctx.ws, ctx.integration.id, ctx.link.id, errorMessage(error));
  const patch: Record<string, unknown> = { [`links.${ctx.link.id}.lastError`]: errorMessage(error), updatedAt: now() };
  if (error instanceof ProviderError && error.status === 401) Object.assign(patch, { status: 'error', lastError: error.message });
  if (error instanceof ProviderError && error.rateLimited) return;
  await integrationRef(ctx.ws, ctx.integration.id).update(patch).catch(() => undefined);
}

// ---------------------------------------------------------------- per-issue sync

/** Which link an issue belongs to: its `external` ref, or the link that mirrors its team. */
export async function linkForIssue(ws: string, issue: Pick<Issue, 'teamId' | 'external'>): Promise<{ integrationId: string; linkId: string } | null> {
  if (issue.external) return { integrationId: issue.external.integrationId, linkId: issue.external.linkId };
  const all = await integrationsCol(ws).limit(20).get();
  for (const d of all.docs) {
    const link = Object.values((d.get('links') ?? {}) as Record<string, IntegrationLink>).find((l) => l.teamId === issue.teamId);
    if (link) return { integrationId: d.id, linkId: link.id };
  }
  return null;
}

/** Entry point for triggers and the retry scheduler. */
export async function syncIssue(ws: string, issueId: string, needs: Needs, opts: { ctx?: LinkContext; remote?: RemoteIssue } = {}): Promise<void> {
  let ctx = opts.ctx;
  if (!ctx) {
    const issue = (await db.doc(`workspaces/${ws}/issues/${issueId}`).get()).data() as Issue | undefined;
    if (!issue) return;
    const where = await linkForIssue(ws, issue);
    if (!where) return;
    const loaded = await loadIntegration(ws, where.integrationId);
    if (!loaded || loaded.integration.status !== 'active') return;
    const c = linkContext(ws, loaded, where.linkId);
    if (!c) return;
    ctx = c;
  }
  const lock = await acquire(ctx, issueId, needs);
  if (!lock) return;
  const ref = syncStateRef(ws, issueId);
  let work: Needs | null = lock.needs;
  let remote = opts.remote;
  try {
    for (let i = 0; work && i < MAX_LOOPS; i++) {
      await processIssue(ctx, issueId, work, remote);
      remote = undefined; // later rounds fetch fresh
      work = await nextOrRelease(ref, lock.lockId);
    }
    if (work) await ref.update({ needs: work, pending: true, lockUntil: 0, lockId: null, retryAt: now() });
  } catch (error) {
    await fail(ctx, ref, lock.lockId, work ?? {}, error);
  }
}

async function processIssue(ctx: LinkContext, issueId: string, needs: Needs, provided?: RemoteIssue): Promise<void> {
  const issueRef = db.doc(`workspaces/${ctx.ws}/issues/${issueId}`);
  const stateRef = syncStateRef(ctx.ws, issueId);
  const [issueSnap, stateSnap] = await Promise.all([issueRef.get(), stateRef.get()]);
  if (!issueSnap.exists) return;
  let issue = { ...(issueSnap.data() as Issue), id: issueId };
  let state = stateSnap.data() as SyncState;
  if (issue.external && (issue.external.integrationId !== ctx.integration.id || issue.external.linkId !== ctx.link.id)) return;
  if (!issue.external && issue.teamId !== ctx.link.teamId) return;
  const fields = ctx.provider.fields;
  const maps = await ctx.maps();

  // 1) First push of an issue created in vBot.
  if (!state.linked) {
    if (provided && (provided.ygIssueId === issueId || provided.id === issue.external?.id)) {
      const mapper = await buildMapper(ctx, provided.fields.parent, issue.parentId, provided.fields.project, issue.projectId);
      state.snapshot = initialSnapshot(fields, localValues(issue), provided.fields, mapper);
      Object.assign(state, { linked: true, remoteId: provided.id, remoteUpdatedAt: provided.updatedAt });
      await stateRef.update({ linked: true, remoteId: provided.id, snapshot: state.snapshot, remoteUpdatedAt: provided.updatedAt });
      provided = undefined;
    } else {
      if (issue.deletedAt || issue.archivedAt || issue.draft) return; // nothing to mirror yet
      const preId = issue.external?.id ?? ctx.provider.newRemoteId();
      if (preId && !issue.external) {
        // Record the id before creating so a concurrent poll recognises the remote item as ours.
        await issueRef.update({ external: externalRef(ctx, { id: preId, identifier: null, url: null }) });
        await stateRef.update({ remoteId: preId });
      }
      const mapper = await buildMapper(ctx, null, issue.parentId);
      const plan = planOutbound(fields, localValues(issue), null, mapper);
      const created = await ctx.provider.createIssue(ctx.pl, plan.patch, issueId, preId);
      state.snapshot = snapshotAfterPush(null, plan, created.fields, mapper);
      Object.assign(state, { linked: true, remoteId: created.id, remoteUpdatedAt: created.updatedAt });
      await Promise.all([
        issueRef.update({ external: externalRef(ctx, created) }),
        stateRef.update({ linked: true, remoteId: created.id, snapshot: state.snapshot, remoteUpdatedAt: created.updatedAt }),
      ]);
      ctx.stats.pushed++;
      needs = { ...needs, comments: true };
      provided = undefined;
    }
  }
  const remoteId = state.remoteId ?? issue.external?.id;
  if (!remoteId) return;

  // 2) Inbound.
  let remote: RemoteIssue | null | undefined = provided;
  if (!remote && needs.pull) {
    remote = await ctx.provider.getIssue(ctx.pl, remoteId);
    if (remote === null) { // deleted (or archived, for Plane) on the remote side
      const t = now();
      if (!issue.archivedAt && !issue.deletedAt) {
        await issueRef.update({ archivedAt: t, updatedAt: t, lastActorId: ctx.integration.provider, lastVia: 'integration' });
      }
      const snap: SyncSnapshot = { local: { ...state.snapshot?.local, archived: true }, remote: { ...state.snapshot?.remote, archived: true } };
      await stateRef.update({ snapshot: snap });
      return;
    }
  }
  if (remote) {
    const r = remote;
    await buildMapper(ctx, null, null, r.fields.project); // imports a new remote project outside the transaction
    const result = await db.runTransaction(async (tx) => {
      const cur = { ...((await tx.get(issueRef)).data() as Issue), id: issueId };
      const mapper = await buildMapper(ctx, r.fields.parent, cur.parentId, r.fields.project, cur.projectId);
      const merged = mergeInbound(fields, r.fields, localValues(cur), state.snapshot, mapper, cur.updatedAt > r.updatedAt);
      const t = now();
      const update = issueUpdate(cur, merged.patch, maps, ctx.integration.provider, t);
      const ext = externalRef(ctx, r);
      if (JSON.stringify(cur.external ?? null) !== JSON.stringify(ext)) update.external = ext;
      if (Object.keys(update).length) tx.update(issueRef, update);
      tx.update(stateRef, { snapshot: merged.snapshot, remoteUpdatedAt: Math.max(state.remoteUpdatedAt ?? 0, r.updatedAt) });
      return { issue: { ...cur, ...update } as Issue, snapshot: merged.snapshot, changed: 'title' in update || 'statusId' in update || Object.keys(merged.patch).length > 0 };
    });
    if (result.changed) ctx.stats.pulled++;
    issue = result.issue;
    state = { ...state, snapshot: result.snapshot };
    if (remote.updatedAt > (stateSnap.get('remoteUpdatedAt') ?? 0) && remote.comments !== null) needs = { ...needs, comments: true };
  }

  // 3) Outbound.
  if (needs.push || remote) {
    const mapper = await buildMapper(ctx, null, issue.parentId);
    const plan = planOutbound(fields, localValues(issue), state.snapshot, mapper);
    if (Object.keys(plan.patch).length) {
      const after = await ctx.provider.updateIssue(ctx.pl, remoteId, plan.patch);
      state.snapshot = snapshotAfterPush(state.snapshot, plan, after.fields, mapper);
      await stateRef.update({ snapshot: state.snapshot, remoteUpdatedAt: Math.max(state.remoteUpdatedAt ?? 0, after.updatedAt) });
      ctx.stats.pushed++;
    }
  }

  // 4) Comments.
  if (needs.comments) await syncComments(ctx, issueRef, issue, remoteId, remote ?? null);
}

// ---------------------------------------------------------------- comments

const commentId = (linkId: string, remoteId: string) => `x${sha256(`${linkId}:${remoteId}`).slice(0, 26)}`;
const plainMentions = (body: string) => body.replace(/@\[([^\]]{1,100})\]\([A-Za-z0-9_-]{1,128}\)/g, '@$1');

interface LocalComment { id: string; body: string; authorId: string; via?: string; deletedAt: number | null; createdAt: number; external?: { id: string } | null }

async function syncComments(ctx: LinkContext, issueRef: DocumentReference, issue: Issue, remoteIssueId: string, remote: RemoteIssue | null) {
  const stateRef = syncStateRef(ctx.ws, issue.id);
  const maps = await ctx.maps();
  const [localSnap, stateSnap] = await Promise.all([issueRef.collection('comments').orderBy('createdAt', 'asc').limit(300).get(), stateRef.get()]);
  const locals: LocalComment[] = localSnap.docs.map((d) => ({ ...(d.data() as LocalComment), id: d.id }));
  const map: Record<string, CommentState> = { ...(stateSnap.get('comments') as Record<string, CommentState> | undefined) };
  const listed = remote?.comments && remote.commentsComplete
    ? { comments: remote.comments, complete: true }
    : await ctx.provider.listComments(ctx.pl, remoteIssueId);
  const remoteById = new Map(listed.comments.map((c) => [c.id, c]));
  const byRemote = new Map(Object.entries(map).map(([lid, c]) => [c.r, lid]));
  for (const c of locals) {
    if (c.external?.id && !map[c.id]) { map[c.id] = { r: c.external.id, l: '', rh: '' }; byRemote.set(c.external.id, c.id); }
  }
  const localsById = new Map(locals.map((c) => [c.id, c]));
  const t = now();
  const save = () => stateRef.update({ comments: map });

  // Inbound: new and edited remote comments; remote deletions when the list is complete.
  for (const rc of listed.comments) {
    const lid = byRemote.get(rc.id);
    const rh = sha256(rc.body);
    if (lid && map[lid]!.rh === rh) continue;
    const body = (ctx.provider.toMarkdown(rc.body).trim() || '(empty comment)').slice(0, 20_000);
    if (!lid) {
      const id = commentId(ctx.link.id, rc.id);
      const author = rc.authorId ? maps.userToMember.get(rc.authorId) : undefined;
      await issueRef.collection('comments').doc(id).create({
        id, issueId: issue.id, authorId: author ?? ctx.integration.provider, via: 'integration', body, mentions: [], reactions: {},
        createdAt: rc.createdAt || t, updatedAt: rc.updatedAt || t, editedAt: null, deletedAt: null,
        external: { provider: ctx.integration.provider, id: rc.id, authorName: author ? null : rc.authorName.slice(0, 120), authorRemoteId: rc.authorId ?? null },
        ...(author ? {} : { authorName: rc.authorName.slice(0, 120) }),
      }).catch((e: unknown) => { if ((e as { code?: number }).code !== 6) throw e; });
      map[id] = { r: rc.id, l: sha256(body), rh };
      byRemote.set(rc.id, id);
      ctx.stats.pulled++;
    } else {
      const lc = localsById.get(lid);
      if (lc && !lc.deletedAt && lc.body !== body) {
        await issueRef.collection('comments').doc(lid).update({ body, updatedAt: t, editedAt: t });
        lc.body = body;
        ctx.stats.pulled++;
      }
      map[lid] = { r: rc.id, l: sha256(lc?.body ?? body), rh };
    }
  }
  if (listed.complete) {
    for (const [lid, c] of Object.entries(map)) {
      if (remoteById.has(c.r) || !c.rh) continue; // never seen remotely yet (still being created)
      const lc = localsById.get(lid);
      if (lc && !lc.deletedAt) await issueRef.collection('comments').doc(lid).update({ deletedAt: t, updatedAt: t });
      delete map[lid];
    }
  }
  await save();

  // Outbound: new, edited and deleted vBot comments.
  for (const c of locals) {
    const entry = map[c.id];
    if (!entry) {
      if (c.deletedAt || c.via === 'integration') continue;
      const name = c.authorId === maps.ownerMember ? null : maps.memberName.get(c.authorId) ?? (c.via === 'automation' ? 'vBot Automation' : 'vBot user');
      const preId = ctx.provider.newRemoteId();
      if (preId) { map[c.id] = { r: preId, l: '', rh: '' }; await save(); }
      const native = ctx.provider.nativeAttribution;
      const body = native ? plainMentions(c.body) : attributedCommentBody(name, plainMentions(c.body));
      const author = native ? { name: maps.memberName.get(c.authorId) ?? (c.via === 'automation' ? 'vBot Automation' : 'vBot user'), avatarUrl: maps.memberPhoto.get(c.authorId) ?? null } : undefined;
      const rc = await ctx.provider.createComment(ctx.pl, remoteIssueId, ctx.provider.fromMarkdown(body), c.id, preId, author);
      map[c.id] = { r: rc.id, l: sha256(c.body), rh: sha256(rc.body) };
      await Promise.all([save(), issueRef.collection('comments').doc(c.id).update({ external: { provider: ctx.integration.provider, id: rc.id, authorName: null } })]);
      ctx.stats.pushed++;
    } else if (c.deletedAt) {
      await ctx.provider.deleteComment(ctx.pl, remoteIssueId, entry.r);
      delete map[c.id];
      await save();
      ctx.stats.pushed++;
    } else if (entry.l && sha256(c.body) !== entry.l) {
      const name = c.authorId === maps.ownerMember ? null : maps.memberName.get(c.authorId) ?? null;
      const body = ctx.provider.nativeAttribution ? plainMentions(c.body) : attributedCommentBody(name, plainMentions(c.body));
      const rc = await ctx.provider.updateComment(ctx.pl, remoteIssueId, entry.r, ctx.provider.fromMarkdown(body));
      map[c.id] = { r: entry.r, l: sha256(c.body), rh: sha256(rc.body) };
      await save();
      ctx.stats.pushed++;
    }
  }
}

// ---------------------------------------------------------------- import and polling

async function defaultStatus(maps: Maps): Promise<WorkflowStatus | undefined> {
  const list = [...maps.statuses.values()].sort((a, b) => a.position - b.position);
  return list.find((s) => s.category === 'unstarted') ?? list.find((s) => s.category === 'backlog') ?? list[0];
}

/** Creates the vBot issue for a remote issue seen for the first time. Idempotent (deterministic id). */
async function importRemote(ctx: LinkContext, remote: RemoteIssue, history = false): Promise<string | null> {
  // Regular sync skips history that is already archived; "Import everything" brings it in, archived.
  if (remote.fields.archived && !history) return null;
  let maps = await ctx.maps();
  if (typeof remote.fields.status === 'string' && !maps.statuses.has(mirroredId(ctx.link.id, remote.fields.status))) {
    await syncMeta(ctx); // a state added remotely since the last refresh
    maps = await ctx.maps();
  }
  const mapper = await buildMapper(ctx, remote.fields.parent, null, remote.fields.project, null);
  const merged = mergeInbound(ctx.provider.fields, remote.fields, {}, null, mapper);
  const p = merged.patch;
  const status = (typeof p.status === 'string' ? maps.statuses.get(p.status) : undefined) ?? await defaultStatus(maps);
  if (!status) throw new ProviderError('The linked team has no workflow states yet', 409);
  const id = `i${sha256(`${ctx.link.id}:${remote.id}`).slice(0, 26)}`;
  const wsRef = db.collection('workspaces').doc(ctx.ws);
  const teamRef = wsRef.collection('teams').doc(ctx.link.teamId);
  const issueRef = wsRef.collection('issues').doc(id);
  if (ctx.sortKey === undefined) {
    const last = await wsRef.collection('issues').where('teamId', '==', ctx.link.teamId).orderBy('sortOrder', 'desc').limit(1).get();
    ctx.sortKey = (last.docs[0]?.get('sortOrder') as string | undefined) ?? null;
  }
  const sortOrder = keyBetween(ctx.sortKey ?? null, null);
  const input = createIssueInput.parse({
    teamId: ctx.link.teamId, title: (p.title as string) || 'Untitled', description: (p.description as string) ?? '',
    priority: (p.priority as number) ?? 0, assigneeIds: ((p.assignees as string[]) ?? []).slice(0, 10), labelIds: ((p.labels as string[]) ?? []).slice(0, 30),
    dueDate: (p.dueDate as string | null) ?? null, startDate: (p.startDate as string | null) ?? null, estimate: (p.estimate as number | null) ?? null,
    parentId: (p.parent as string | null) ?? null, projectId: (p.project as string | null) ?? null,
  });
  const creator = (remote.creatorId ? maps.userToMember.get(remote.creatorId) : undefined) ?? ctx.integration.provider;
  const created = await db.runTransaction(async (tx) => {
    const [team, existing] = await Promise.all([tx.get(teamRef), tx.get(issueRef)]);
    if (existing.exists) return false;
    if (!team.exists || team.get('archivedAt')) throw new ProviderError('The linked vBot team no longer exists', 409);
    const number = (team.get('issueCounter') as number) + 1;
    const issue = newIssueRecord(id, { uid: creator, email: null, via: 'integration' }, input, { key: team.get('key') as string, private: team.get('private') === true }, number, status, sortOrder, 'integration');
    Object.assign(issue, { subscriberIds: input.assigneeIds, lastActorId: ctx.integration.provider, external: externalRef(ctx, remote) });
    if (remote.createdAt) Object.assign(issue, { createdAt: Math.min(remote.createdAt, issue.createdAt) });
    if (remote.fields.archived) Object.assign(issue, { archivedAt: remote.updatedAt || now() });
    // Tasks that were already assigned when vBot first read them must not start agents (auto-start.ts).
    if (history || ctx.link.importing) Object.assign(issue, { importedBacklog: true });
    tx.update(teamRef, { issueCounter: number });
    tx.create(issueRef, issue);
    const t = now();
    const state: SyncState = {
      workspaceId: ctx.ws, issueId: id, integrationId: ctx.integration.id, linkId: ctx.link.id, remoteId: remote.id, linked: true,
      snapshot: merged.snapshot, remoteUpdatedAt: remote.updatedAt, comments: {}, lockUntil: 0, lockId: null, needs: {},
      pending: false, retryAt: 0, attempts: 0, lastError: null, updatedAt: t,
    };
    tx.set(syncStateRef(ctx.ws, id), state);
    return true;
  });
  if (!created) return id;
  ctx.sortKey = sortOrder;
  ctx.stats.pulled++;
  const hasComments = remote.comments === null || remote.comments.length > 0;
  if (hasComments) await syncIssue(ctx.ws, id, { comments: true }, { ctx, remote });
  return id;
}

/** Handles one remote issue seen by a poll or a webhook. */
export async function pullRemoteIssue(ctx: LinkContext, remote: RemoteIssue, opts: { comments?: boolean; history?: boolean } = {}): Promise<void> {
  let localId: string | null = null;
  if (remote.ygIssueId && /^[A-Za-z0-9_-]{1,128}$/.test(remote.ygIssueId)) {
    const s = await db.doc(`workspaces/${ctx.ws}/issues/${remote.ygIssueId}`).get();
    if (s.exists && s.get('teamId') === ctx.link.teamId) localId = s.id;
  }
  localId ??= await findLocalByRemote(ctx.ws, remote.id);
  if (!localId) {
    // Personal links import only issues assigned to their owner (issues assigned later arrive when they change).
    if (ctx.link.scope === 'mine') {
      const mine = await myRemoteIds(ctx);
      if (!((remote.fields.assignees as string[] | undefined) ?? []).some((id) => mine.has(id))) return;
    }
    await importRemote(ctx, remote, opts.history);
    return;
  }
  const state = (await syncStateRef(ctx.ws, localId).get()).data() as SyncState | undefined;
  const changed = !state?.linked || remote.updatedAt > (state.remoteUpdatedAt ?? 0);
  if (!changed && !opts.comments) return;
  await syncIssue(ctx.ws, localId, { pull: true, ...(changed && remote.comments === null ? { comments: true } : {}), ...(opts.comments ? { comments: true } : {}) }, { ctx, remote });
}

/** Webhook path: re-read the remote issue (never trust payload contents beyond its id). */
export async function pullRemoteIssueById(ctx: LinkContext, remoteId: string): Promise<void> {
  const localId = await findLocalByRemote(ctx.ws, remoteId);
  if (localId) {
    await syncIssue(ctx.ws, localId, { pull: true, comments: true }, { ctx });
    return;
  }
  const remote = await ctx.provider.getIssue(ctx.pl, remoteId);
  if (remote) await pullRemoteIssue(ctx, remote, { comments: true });
}

/**
 * One polling pass over a link, resumable across runs: pages through remote issues updated since the
 * cursor and syncs each. Returns whether the pass reached the end.
 */
/** Remote accounts of a personal link's owner (same email, linked account, or the API key's owner). */
const PROVIDER_NAME: Record<string, string> = { linear: 'Linear', plane: 'Plane' };

export async function myRemoteIds(ctx: LinkContext): Promise<Set<string>> {
  const maps = await ctx.maps();
  const out = new Set<string>();
  for (const [remote, member] of maps.userToMember) if (member === ctx.link.ownerUid) out.add(remote);
  // The account that connected the integration (API key / OAuth) is the owner's when they match.
  const account = ctx.integration.account?.id;
  if (account && maps.ownerMember && maps.ownerMember === ctx.link.ownerUid) out.add(account);
  return out;
}

export async function pullLink(ctx: LinkContext, deadline: number): Promise<{ done: boolean }> {
  if (ctx.link.scope === 'mine' && !(await myRemoteIds(ctx)).size) {
    const who = PROVIDER_NAME[ctx.integration.provider] ?? 'remote';
    await flushStats(ctx, { lastSyncAt: now(), importing: false, lastError: `Only your issues are synced here, but vBot doesn't know your ${who} account yet. Link it in Settings → Linked accounts.` });
    return { done: true };
  }
  const ref = cursorRef(ctx.integration.id, ctx.link.id);
  const cur = ((await ref.get()).data() ?? {}) as Partial<StoredCursor> & { metaAt?: number };
  if (!cur.metaAt || now() - cur.metaAt > META_TTL_MS) await syncMeta(ctx);
  const baseSince = cur.since ?? 0;
  const since = Math.max(0, baseSince - OVERLAP_MS);
  let page = cur.page ?? null;
  let maxSeen = cur.maxSeen ?? baseSince;
  let done = false;
  try {
    while (Date.now() < deadline) {
      const res = await ctx.provider.listIssues(ctx.pl, since, page);
      for (const remote of res.issues) {
        await pullRemoteIssue(ctx, remote);
        maxSeen = Math.max(maxSeen, remote.updatedAt);
      }
      page = res.next;
      if (!page) {
        done = true;
        await ref.set({ since: maxSeen, page: null, maxSeen }, { merge: true });
        break;
      }
      await ref.set({ since: baseSince, page, maxSeen }, { merge: true });
    }
  } finally {
    await flushStats(ctx, done ? { lastSyncAt: now(), lastError: null, importing: false } : { lastSyncAt: now() });
  }
  return { done };
}

export async function flushStats(ctx: LinkContext, extra: Partial<IntegrationLink> = {}): Promise<void> {
  const p = `links.${ctx.link.id}`;
  const patch: Record<string, unknown> = { updatedAt: now() };
  for (const [k, v] of Object.entries(extra)) patch[`${p}.${k}`] = v;
  if (ctx.stats.pulled) patch[`${p}.pulled`] = FieldValue.increment(ctx.stats.pulled);
  if (ctx.stats.pushed) patch[`${p}.pushed`] = FieldValue.increment(ctx.stats.pushed);
  ctx.stats = { pulled: 0, pushed: 0 };
  const snap = await integrationRef(ctx.ws, ctx.integration.id).get();
  if (!snap.exists || !snap.get(`links`)?.[ctx.link.id]) return; // unlinked meanwhile
  await snap.ref.update(patch);
}
