/**
 * Project sync (Linear Projects tab ↔ vBot projects). Same three-way merge as issues
 * (packages/domain/src/integrations.ts) over PROJECT_SYNC_FIELDS, with a per-project lease.
 *
 * - Remote projects that include at least one linked team are imported (deterministic vBot ids).
 * - A vBot project is pushed only when someone asks for it (`pushProject`); from then on edits flow both ways.
 * - Echo safety: the outbound trigger only pushes fields that differ from the stored snapshot, and inbound
 *   writes update the project and its snapshot together, so vBot's own writes never bounce back.
 */
import type { DocumentReference } from '@yg/localdb/admin';
import { randomUUID } from 'node:crypto';
import {
  initialSnapshot, linearProjectStateToLocal, localProjectStateToLinear, mergeInbound, planOutbound, PROJECT_SYNC_FIELDS, snapshotAfterPush,
  type ExternalProjectRef, type FieldValues, type Project, type ProjectState, type SyncMapper, type SyncSnapshot,
} from '@yg/domain';
import { db, now } from '../core/admin.js';
import { sha256 } from './crypto.js';
import { linkContext, loadIntegration, type LoadedIntegration, type Maps } from './engine.js';
import type { ProjectApi, RemoteProject } from './providers/types.js';
import { cursorRef } from './store.js';

const LEASE_MS = 90_000;
const OVERLAP_MS = 2 * 60_000;
const MAX_LOOPS = 3;

export const projectSyncRef = (ws: string, projectId: string) => db.doc(`_server/integrationProjectSync/items/${ws}__${projectId}`);
const projectsCol = (ws: string) => db.collection(`workspaces/${ws}/projects`);
/** Deterministic id for an imported project, so concurrent imports converge on one document. */
export const importedProjectId = (integrationId: string, remoteId: string) => `lp${sha256(`${integrationId}:${remoteId}`).slice(0, 24)}`;

interface ProjectSyncState {
  workspaceId: string;
  projectId: string;
  integrationId: string;
  remoteId: string;
  snapshot: SyncSnapshot | null;
  remoteUpdatedAt: number;
  lockUntil: number;
  lockId: string | null;
  /** Someone asked for a sync while the lease was held; the holder runs again. */
  dirty: boolean;
  /** A push failed; the scheduler retries it. */
  pending?: boolean;
  updatedAt: number;
}

export interface ProjectContext {
  ws: string;
  loaded: LoadedIntegration;
  api: ProjectApi;
  maps: Maps;
  /** Remote team id ↔ vBot team id for this integration's links. */
  teamToLocal: Map<string, string>;
  teamToRemote: Map<string, string>;
}

/** Null when the provider has no projects, or the integration has no linked team yet. */
export async function projectContext(ws: string, loaded: LoadedIntegration): Promise<ProjectContext | null> {
  const api = loaded.provider.projects;
  const links = Object.values(loaded.integration.links ?? {});
  if (!api || !links.length) return null;
  return projectContextFrom(ws, loaded, await linkContext(ws, loaded, links[0]!.id)!.maps());
}

export function projectContextFrom(ws: string, loaded: LoadedIntegration, maps: Maps): ProjectContext | null {
  const api = loaded.provider.projects;
  if (!api) return null;
  const links = Object.values(loaded.integration.links ?? {});
  return {
    ws, loaded, api, maps,
    teamToLocal: new Map(links.map((l) => [l.remoteId, l.teamId])),
    teamToRemote: new Map(links.map((l) => [l.teamId, l.remoteId])),
  };
}

function localValues(p: Project): FieldValues {
  return {
    name: p.name, description: p.description ?? '', projectState: p.state, lead: p.leadId ?? null,
    startDate: p.startDate ?? null, targetDate: p.targetDate ?? null, teams: [...(p.teamIds ?? [])],
  };
}

function mapper(ctx: ProjectContext): SyncMapper {
  return {
    toLocal(f, v) {
      switch (f) {
        case 'name': return String(v ?? '').trim().slice(0, 120) || 'Untitled project';
        case 'description': return String(v ?? '').slice(0, 20_000);
        case 'projectState': return linearProjectStateToLocal(String(v));
        case 'lead': return v === null ? null : ctx.maps.userToMember.get(String(v));
        default: return v;
      }
    },
    toRemote(f, v) {
      switch (f) {
        case 'projectState': return localProjectStateToLinear(v as ProjectState)[0];
        case 'lead': return v === null ? null : ctx.maps.memberToUser.get(String(v));
        default: return v;
      }
    },
    idToLocal: (_f, id) => ctx.teamToLocal.get(id),
    idToRemote: (_f, id) => ctx.teamToRemote.get(id),
    fingerprint: (_side, f, v) => (f === 'description' ? sha256(String(v ?? '')) : v),
  };
}

/** Local field patch → database update for the project. */
function projectUpdate(p: Project, patch: FieldValues, t: number): Record<string, unknown> {
  const u: Record<string, unknown> = {};
  if (patch.name !== undefined) u.name = patch.name;
  if (patch.description !== undefined) u.description = patch.description;
  if (patch.projectState !== undefined) u.state = patch.projectState;
  if (patch.lead !== undefined) {
    u.leadId = patch.lead;
    if (patch.lead && !(p.memberIds ?? []).includes(String(patch.lead))) u.memberIds = [...(p.memberIds ?? []), String(patch.lead)].slice(0, 200);
  }
  if (patch.startDate !== undefined) u.startDate = patch.startDate;
  if (patch.targetDate !== undefined) u.targetDate = patch.targetDate;
  if (patch.teams !== undefined) u.teamIds = (patch.teams as string[]).slice(0, 50);
  if (Object.keys(u).length) u.updatedAt = t;
  return u;
}

const externalOf = (ctx: ProjectContext, remote: { id: string; url: string | null }): ExternalProjectRef =>
  ({ provider: ctx.loaded.integration.provider, integrationId: ctx.loaded.integration.id, id: remote.id, url: remote.url });

// ---------------------------------------------------------------- lease

async function acquire(ref: DocumentReference): Promise<string | null> {
  const lockId = randomUUID();
  return db.runTransaction(async (tx) => {
    const s = (await tx.get(ref)).data() as ProjectSyncState | undefined;
    if (!s) return null;
    if (s.lockUntil > now() && s.lockId) { tx.update(ref, { dirty: true }); return null; }
    tx.update(ref, { lockId, lockUntil: now() + LEASE_MS, dirty: false });
    return lockId;
  });
}

/** True when more work arrived while we held the lease (keep the lease and run again). */
async function releaseOrContinue(ref: DocumentReference, lockId: string): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const s = (await tx.get(ref)).data() as ProjectSyncState | undefined;
    if (!s || s.lockId !== lockId) return false;
    if (s.dirty) { tx.update(ref, { dirty: false, lockUntil: now() + LEASE_MS }); return true; }
    tx.update(ref, { lockId: null, lockUntil: 0, updatedAt: now() });
    return false;
  });
}

// ---------------------------------------------------------------- sync one project

/** Pull + merge + push for one synced project. `remote` skips the fetch when the caller already has it. */
export async function syncProject(ctx: ProjectContext, projectId: string, remote?: RemoteProject): Promise<void> {
  const stateRef = projectSyncRef(ctx.ws, projectId);
  const lockId = await acquire(stateRef);
  if (!lockId) return;
  try {
    for (let loop = 0; loop < MAX_LOOPS; loop++) {
      await processProject(ctx, projectId, remote);
      remote = undefined;
      if (!(await releaseOrContinue(stateRef, lockId))) return;
    }
  } finally {
    await db.runTransaction(async (tx) => {
      const s = (await tx.get(stateRef)).data() as ProjectSyncState | undefined;
      if (s?.lockId === lockId) tx.update(stateRef, { lockId: null, lockUntil: 0, updatedAt: now() });
    }).catch(() => undefined);
  }
}

async function processProject(ctx: ProjectContext, projectId: string, provided?: RemoteProject): Promise<void> {
  const projectRef = projectsCol(ctx.ws).doc(projectId);
  const stateRef = projectSyncRef(ctx.ws, projectId);
  const state = (await stateRef.get()).data() as ProjectSyncState;
  const m = mapper(ctx);
  const remote = provided ?? (await ctx.api.getProject(state.remoteId));
  if (!remote || remote.archived) {
    const t = now();
    await db.runTransaction(async (tx) => {
      const p = await tx.get(projectRef);
      if (p.exists && !p.get('archivedAt')) tx.update(projectRef, { archivedAt: t, updatedAt: t });
    });
    return;
  }
  const snapshot = await db.runTransaction(async (tx) => {
    const snap = await tx.get(projectRef);
    if (!snap.exists) return null;
    const cur = { ...(snap.data() as Project), id: projectId };
    const merged = mergeInbound(PROJECT_SYNC_FIELDS, remote.fields, localValues(cur), state.snapshot, m, cur.updatedAt > remote.updatedAt);
    const t = now();
    const update = projectUpdate(cur, merged.patch, t);
    const ext = externalOf(ctx, remote);
    if (JSON.stringify(cur.external ?? null) !== JSON.stringify(ext)) update.external = ext;
    if (cur.archivedAt) Object.assign(update, { archivedAt: null, updatedAt: t }); // live again remotely
    if (Object.keys(update).length) tx.update(projectRef, update);
    tx.update(stateRef, { snapshot: merged.snapshot, remoteUpdatedAt: Math.max(state.remoteUpdatedAt ?? 0, remote.updatedAt) });
    return { project: { ...cur, ...update } as Project, snapshot: merged.snapshot };
  });
  if (!snapshot) return;
  const plan = planOutbound(PROJECT_SYNC_FIELDS, localValues(snapshot.project), snapshot.snapshot, m);
  if (!Object.keys(plan.patch).length) return;
  const after = await ctx.api.updateProject(state.remoteId, plan.patch);
  await stateRef.update({ snapshot: snapshotAfterPush(snapshot.snapshot, plan, after.fields, m), remoteUpdatedAt: after.updatedAt, pending: false });
}

/** Scheduler: re-run project pushes that failed earlier. */
export async function retryPendingProjects(deadline: number): Promise<void> {
  const pending = await db.collection('_server/integrationProjectSync/items').where('pending', '==', true).limit(50).get();
  const contexts = new Map<string, ProjectContext | null>();
  for (const doc of pending.docs) {
    if (Date.now() > deadline) return;
    const s = doc.data() as ProjectSyncState;
    const key = `${s.workspaceId}/${s.integrationId}`;
    if (!contexts.has(key)) {
      const loaded = await loadIntegration(s.workspaceId, s.integrationId).catch(() => null);
      contexts.set(key, loaded && loaded.integration.status === 'active' ? await projectContext(s.workspaceId, loaded).catch(() => null) : null);
    }
    const ctx = contexts.get(key);
    if (!ctx) { await doc.ref.update({ pending: false }); continue; }
    await syncProject(ctx, s.projectId).catch((e: unknown) => console.warn('Project retry failed', s.projectId, e instanceof Error ? e.message : e));
  }
}

// ---------------------------------------------------------------- import / pull

/** Creates or updates the vBot project for a remote project. Returns the vBot project id, or null when not imported. */
export async function pullRemoteProject(ctx: ProjectContext, remote: RemoteProject): Promise<string | null> {
  const existing = ctx.maps.projectToLocal.get(remote.id)
    ?? (await projectsCol(ctx.ws).where('external.id', '==', remote.id).limit(1).get()).docs[0]?.id;
  if (existing) {
    await ensureState(ctx, existing, remote.id);
    await syncProject(ctx, existing, remote);
    return existing;
  }
  // Only projects that include a team linked here, and that are live.
  if (remote.archived || !(remote.fields.teams as string[] | undefined)?.some((id) => ctx.teamToLocal.has(id))) return null;
  const id = importedProjectId(ctx.loaded.integration.id, remote.id);
  const m = mapper(ctx);
  const t = now();
  const v = (f: (typeof PROJECT_SYNC_FIELDS)[number]) => m.toLocal(f, remote.fields[f] ?? null);
  const teams = (remote.fields.teams as string[]).map((r) => ctx.teamToLocal.get(r)).filter((x): x is string => !!x);
  const lead = (v('lead') as string | null | undefined) ?? null;
  const project: Project = {
    id, name: String(v('name')), key: null, description: String(v('description') ?? ''), icon: null, color: '#5E6AD2',
    state: v('projectState') as ProjectState, health: 'none', leadId: lead, memberIds: lead ? [lead] : [], teamIds: teams,
    startDate: (remote.fields.startDate as string | null) ?? null, targetDate: (remote.fields.targetDate as string | null) ?? null,
    private: false, external: externalOf(ctx, remote), issueCount: 0, completedIssueCount: 0, createdAt: t, updatedAt: t, archivedAt: null,
  };
  const created = await db.runTransaction(async (tx) => {
    if ((await tx.get(projectsCol(ctx.ws).doc(id))).exists) return false;
    tx.create(projectsCol(ctx.ws).doc(id), project);
    tx.set(projectSyncRef(ctx.ws, id), {
      workspaceId: ctx.ws, projectId: id, integrationId: ctx.loaded.integration.id, remoteId: remote.id,
      snapshot: initialSnapshot(PROJECT_SYNC_FIELDS, localValues(project), remote.fields, m), remoteUpdatedAt: remote.updatedAt,
      lockUntil: 0, lockId: null, dirty: false, updatedAt: t,
    } satisfies ProjectSyncState);
    return true;
  });
  if (!created) await syncProject(ctx, id, remote);
  ctx.maps.projectToLocal.set(remote.id, id);
  ctx.maps.projectToRemote.set(id, remote.id);
  return id;
}

async function ensureState(ctx: ProjectContext, projectId: string, remoteId: string) {
  const ref = projectSyncRef(ctx.ws, projectId);
  await ref.create({
    workspaceId: ctx.ws, projectId, integrationId: ctx.loaded.integration.id, remoteId,
    snapshot: null, remoteUpdatedAt: 0, lockUntil: 0, lockId: null, dirty: false, updatedAt: now(),
  } satisfies ProjectSyncState).catch((e: unknown) => { if ((e as { code?: number }).code !== 6) throw e; });
}

/** An issue points at a remote project vBot hasn't seen yet: import it on demand. */
export async function ensureRemoteProject(ctx: ProjectContext, remoteId: string): Promise<string | null> {
  const known = ctx.maps.projectToLocal.get(remoteId);
  if (known) return known;
  const remote = await ctx.api.getProject(remoteId);
  return remote ? pullRemoteProject(ctx, remote) : null;
}

/** Poll step: projects changed since the last run. Runs before issues so their project field can map. */
export async function pullProjects(ctx: ProjectContext, deadline: number): Promise<void> {
  const ref = cursorRef(ctx.loaded.integration.id, 'projects');
  const cur = ((await ref.get()).data() ?? {}) as { since?: number; page?: string | null; maxSeen?: number };
  const baseSince = cur.since ?? 0;
  let page = cur.page ?? null;
  let maxSeen = cur.maxSeen ?? baseSince;
  while (Date.now() < deadline) {
    const res = await ctx.api.listProjects(Math.max(0, baseSince - OVERLAP_MS), page);
    for (const remote of res.projects) {
      await pullRemoteProject(ctx, remote);
      maxSeen = Math.max(maxSeen, remote.updatedAt);
    }
    page = res.next;
    await ref.set(page ? { since: baseSince, page, maxSeen } : { since: maxSeen, page: null, maxSeen }, { merge: true });
    if (!page) return;
  }
}

// ---------------------------------------------------------------- push (create remotely)

/** Creates the vBot project in the provider and starts syncing it. `teamId` must be a team linked to this integration. */
export async function pushProject(ctx: ProjectContext, projectId: string, teamId: string): Promise<ExternalProjectRef> {
  const projectRef = projectsCol(ctx.ws).doc(projectId);
  const remoteTeam = ctx.teamToRemote.get(teamId);
  if (!remoteTeam) throw new Error('team not linked');
  const preId = randomUUID();
  const t = now();
  // Claim the project first so two clicks (or two integrations) can't create it twice.
  const project = await db.runTransaction(async (tx) => {
    const snap = await tx.get(projectRef);
    if (!snap.exists) return null;
    const p = { ...(snap.data() as Project), id: projectId };
    if (p.external) return { ...p, claimed: false };
    const teamIds = [...new Set([...(p.teamIds ?? []), teamId])].slice(0, 50);
    tx.update(projectRef, { teamIds, external: { provider: ctx.loaded.integration.provider, integrationId: ctx.loaded.integration.id, id: preId, url: null }, updatedAt: t });
    tx.set(projectSyncRef(ctx.ws, projectId), {
      workspaceId: ctx.ws, projectId, integrationId: ctx.loaded.integration.id, remoteId: preId,
      snapshot: null, remoteUpdatedAt: 0, lockUntil: t + LEASE_MS, lockId: 'create', dirty: false, updatedAt: t,
    } satisfies ProjectSyncState);
    return { ...p, teamIds, claimed: true };
  });
  if (!project) throw new Error('project not found');
  if (!project.claimed) return project.external!;
  const m = mapper(ctx);
  const plan = planOutbound(PROJECT_SYNC_FIELDS, localValues(project), null, m);
  let created: RemoteProject;
  try {
    created = await ctx.api.createProject(plan.patch, preId);
  } catch (e) {
    // Undo the claim so the user can retry.
    await Promise.all([
      projectRef.update({ external: null, updatedAt: now() }),
      projectSyncRef(ctx.ws, projectId).delete(),
    ]);
    throw e;
  }
  const ext = externalOf(ctx, created);
  await Promise.all([
    projectRef.update({ external: ext }),
    projectSyncRef(ctx.ws, projectId).update({
      snapshot: snapshotAfterPush(null, plan, created.fields, m), remoteUpdatedAt: created.updatedAt, lockId: null, lockUntil: 0, updatedAt: now(),
    }),
  ]);
  ctx.maps.projectToLocal.set(created.id, projectId);
  ctx.maps.projectToRemote.set(projectId, created.id);
  return ext;
}
