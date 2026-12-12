/**
 * "Import everything": copies the full history of a Linear/Plane integration into its linked vBot teams,
 * on top of the regular two-way sync (which keeps running). Phases, each resumable from a cursor:
 *
 *  issues    every remote issue incl. archived ones, with all comments (regular sync skips archived history)
 *  extras    per-issue links, file attachments (copied) and relations (blocks / duplicates / relates)
 *  files     images and files embedded in descriptions and comments (copied; Markdown keeps the original
 *            URL and the app renders the copy, so nothing is rewritten and nothing echoes back)
 *  projects  Linear: all projects, milestones and project updates; Plane: modules → vBot projects
 *  documents Linear documents / Plane pages → vBot documents
 *
 * The job lives in `_server/integrationMigrations/items/{integrationId}`; each write re-triggers
 * `integrationMigrate`, which works for a few minutes under a lease and saves its cursor. The 5-minute
 * scheduler restarts a stalled job. Progress is mirrored to the integration doc (`migration`) for the UI.
 */
import {
  buildSearchTokens, MIGRATION_PHASES, type Integration, type IntegrationMigration, type MigrationPhase, type ProjectState,
} from '@yg/domain';
import { FieldPath, FieldValue } from '@yg/localdb/admin';
import { db, now, collectionRef } from '../core/admin.js';
import { importAttachment, importedAttachmentId } from '../services/attachments.js';
import { sha256 } from './crypto.js';
import { errorMessage, findLocalByRemote, linkContext, loadIntegration, pullRemoteIssue, type LinkContext, type LoadedIntegration } from './engine.js';
import { importedProjectId, projectContext, pullRemoteProject } from './projects.js';
import { ProviderError, UnsupportedError, type MigrationApi, type RemoteRelationType } from './providers/types.js';
import { integrationRef } from './store.js';

export const migrations = collectionRef('_server/integrationMigrations/items');
const LEASE_MS = 9 * 60_000;
const MAX_SKIPPED = 50;

export interface MigrationJob {
  workspaceId: string;
  integrationId: string;
  requestedBy: string;
  state: IntegrationMigration['state'];
  phase: MigrationPhase;
  /** Index into the integration's link ids (sorted). */
  linkIdx: number;
  page: string | null;
  tick: number;
  lockUntil: number;
  lockId: string | null;
  updatedAt: number;
}

const hashId = (prefix: string, s: string, n = 26) => `${prefix}${sha256(s).slice(0, n)}`;

/** Starts (or restarts) the job. Returns the status shown in the UI. */
export async function startMigration(ws: string, integration: Integration, uid: string): Promise<IntegrationMigration> {
  const ref = migrations.doc(integration.id);
  const t = now();
  const status: IntegrationMigration = {
    state: 'running', phase: 'issues', requestedBy: uid, startedAt: t, finishedAt: null, updatedAt: t,
    counts: {}, skipped: [], skippedTotal: 0, lastError: null,
  };
  const started = await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (cur.exists && cur.get('state') === 'running' && (cur.get('lockUntil') as number) > t) return false;
    tx.set(ref, {
      workspaceId: ws, integrationId: integration.id, requestedBy: uid, state: 'running', phase: 'issues',
      // The trigger runs a slice whenever `tick` changes, so a restart must change it too.
      linkIdx: 0, page: null, tick: ((cur.get('tick') as number | undefined) ?? -1) + 1, lockUntil: 0, lockId: null, updatedAt: t,
    } satisfies MigrationJob);
    tx.update(integrationRef(ws, integration.id), { migration: status, updatedAt: t });
    return true;
  });
  if (!started) return (await integrationRef(ws, integration.id).get()).get('migration') as IntegrationMigration;
  return status;
}

class Run {
  counts: Record<string, number> = {};
  skipped: { what: string; reason: string }[] = [];
  constructor(readonly ws: string, readonly loaded: LoadedIntegration, readonly job: MigrationJob, readonly api: MigrationApi, readonly deadline: number) {}
  count(k: string, n = 1) { this.counts[k] = (this.counts[k] ?? 0) + n; }
  skip(what: string, reason: string) { this.skipped.push({ what: what.slice(0, 200), reason: reason.slice(0, 200) }); }
  get timeUp() { return Date.now() > this.deadline; }
  get linkIds() { return Object.keys(this.loaded.integration.links ?? {}).sort(); }
  ctx(linkId: string): LinkContext {
    const c = linkContext(this.ws, this.loaded, linkId);
    if (!c) throw new Error('Link disappeared');
    return c;
  }
}

/** Local issue ids for remote ids, cached for the run. */
const localCache = new Map<string, string | null>();
async function local(ws: string, remoteId: string): Promise<string | null> {
  const key = `${ws}/${remoteId}`;
  if (!localCache.has(key)) localCache.set(key, await findLocalByRemote(ws, remoteId));
  return localCache.get(key)!;
}

const sysWrite = (provider: string) => ({ lastVia: 'integration', lastActorId: provider, updatedAt: now() });

// ---------------------------------------------------------------- phases. Each returns true when finished.

async function phaseIssues(run: Run): Promise<boolean> {
  const ctx = run.ctx(run.linkIds[run.job.linkIdx]!);
  while (!run.timeUp) {
    const res = await ctx.provider.listIssues(ctx.pl, 0, run.job.page);
    for (const remote of res.issues) {
      await pullRemoteIssue(ctx, remote, { history: true, comments: true });
      run.count('issues');
    }
    run.job.page = res.next;
    if (!res.next) return true;
  }
  return false;
}

async function copyFile(run: Run, issueId: string, url: string, name: string, label: string) {
  try {
    const exists = await db.doc(`workspaces/${run.ws}/issues/${issueId}/attachments/${importedAttachmentId(url)}`).get();
    if (exists.exists) return;
    const file = await run.api.download(url);
    const r = await importAttachment(run.ws, issueId, run.job.requestedBy, { url, name: name || file.name || 'file', bytes: file.bytes });
    if (r === 'created') run.count('files');
    else if (r === 'limit') run.skip(`${label}: ${name || url}`, 'The issue already has 50 attachments');
    else if (r === 'too-large') run.skip(`${label}: ${name || url}`, 'Empty or larger than 25 MB');
  } catch (e) {
    if (e instanceof ProviderError && e.rateLimited) throw e;
    run.skip(`${label}: ${name || url}`, errorMessage(e));
  }
}

async function phaseExtras(run: Run): Promise<boolean> {
  const ctx = run.ctx(run.linkIds[run.job.linkIdx]!);
  const provider = run.loaded.integration.provider;
  const teamOf = new Map<string, string>();
  const team = async (id: string) => {
    if (!teamOf.has(id)) teamOf.set(id, (await db.doc(`workspaces/${run.ws}/issues/${id}`).get()).get('teamId') as string);
    return teamOf.get(id)!;
  };
  while (!run.timeUp) {
    const res = await run.api.listIssueExtras(ctx.pl, run.job.page);
    for (const item of res.items) {
      const lid = await local(run.ws, item.remoteIssueId);
      if (!lid) continue;
      const issue = db.doc(`workspaces/${run.ws}/issues/${lid}`);
      for (const l of item.links.slice(0, 50)) {
        const lref = issue.collection('links').doc(hashId('l', l.url, 20));
        if ((await lref.get()).exists) continue;
        await lref.set({ url: l.url.slice(0, 2048), title: l.title.slice(0, 300), source: provider, createdAt: now() });
        run.count('links');
      }
      for (const f of item.files) await copyFile(run, lid, f.url, f.name, 'Attachment');
      for (const r of item.relations) {
        const [from, to] = [await local(run.ws, r.from), await local(run.ws, r.to)];
        if (!from || !to || from === to) { if (!from || !to) run.skip(`Relation ${r.type}`, 'The other issue is in a team that is not linked'); continue; }
        const [a, b] = r.type === 'relates' && from > to ? [to, from] : [from, to];
        const id = hashId('rl', `${r.type}:${a}:${b}`, 24);
        const rref = db.doc(`workspaces/${run.ws}/relations/${id}`);
        if ((await rref.get()).exists) continue;
        await rref.set({
          id, type: r.type satisfies RemoteRelationType, fromIssueId: a, toIssueId: b, fromTeamId: await team(a), toTeamId: await team(b),
          createdBy: run.job.requestedBy, createdAt: now(),
        });
        run.count('relations');
      }
    }
    run.job.page = res.next;
    if (!res.next) return true;
  }
  return false;
}

/** Embedded files: scans descriptions and comments of this integration's issues, paged by issue id. */
async function phaseFiles(run: Run): Promise<boolean> {
  const { extractUrls } = await import('@yg/domain');
  while (!run.timeUp) {
    let q = db.collection(`workspaces/${run.ws}/issues`).where('external.integrationId', '==', run.loaded.integration.id)
      .orderBy(FieldPath.documentId()).limit(50);
    if (run.job.page) q = q.startAfter(run.job.page);
    const page = await q.get();
    for (const d of page.docs) {
      const comments = await d.ref.collection('comments').where('deletedAt', '==', null).limit(300).get();
      const bodies = [String(d.get('description') ?? ''), ...comments.docs.map((c) => String(c.get('body') ?? ''))];
      for (const url of new Set(bodies.flatMap((b) => extractUrls(b)))) {
        if (run.api.isFileUrl(url)) await copyFile(run, d.id, url, '', String(d.get('identifier')));
      }
    }
    if (page.size < 50) return true;
    run.job.page = page.docs.at(-1)!.id;
  }
  return false;
}

const MODULE_STATE: Record<string, ProjectState> = {
  backlog: 'planned', planned: 'planned', 'in-progress': 'active', in_progress: 'active', paused: 'paused', completed: 'completed', cancelled: 'canceled', canceled: 'canceled',
};

async function phaseProjects(run: Run): Promise<boolean> {
  const integ = run.loaded.integration;
  const anyCtx = run.ctx(run.linkIds[0]!);
  const maps = await anyCtx.maps();
  const person = (remoteId: string | null) => (remoteId ? maps.userToMember.get(remoteId) ?? null : null);
  const t = now();
  if (run.api.projectHistory) {
    // All projects first (a regular poll only sees recently changed ones), then their history.
    const pctx = await projectContext(run.ws, run.loaded);
    if (pctx && run.loaded.provider.projects) {
      let page: string | null = null;
      do {
        const res = await run.loaded.provider.projects.listProjects(0, page);
        for (const p of res.projects) await pullRemoteProject(pctx, p);
        page = res.next;
      } while (page && !run.timeUp);
    }
    const projects = await db.collection(`workspaces/${run.ws}/projects`).where('external.integrationId', '==', integ.id).limit(400).get();
    for (const p of projects.docs) {
      const remoteId = p.get('external.id') as string;
      const h = await run.api.projectHistory(remoteId);
      for (const m of h.milestones) {
        const id = hashId('ms', `${integ.id}:${m.id}`);
        await p.ref.collection('milestones').doc(id).set({ id, projectId: p.id, name: m.name.slice(0, 120), targetDate: m.targetDate, position: m.position }, { merge: true });
        run.count('milestones');
        for (const rid of m.issueIds) {
          const lid = await local(run.ws, rid);
          if (lid) await db.doc(`workspaces/${run.ws}/issues/${lid}`).update({ milestoneId: id, ...sysWrite(integ.provider) });
        }
      }
      for (const u of h.updates) {
        const id = hashId('pu', `${integ.id}:${u.id}`);
        const author = person(u.authorId);
        await p.ref.collection('updates').doc(id).set({
          id, body: u.body.slice(0, 100_000), health: u.health, authorId: author ?? integ.provider, authorName: author ? null : u.authorName,
          createdAt: u.createdAt, updatedAt: u.createdAt,
        }, { merge: true });
        run.count('updates');
      }
      if (run.timeUp) return false; // re-running is idempotent
    }
  }
  if (run.api.listModules) {
    for (const linkId of run.linkIds) {
      const ctx = run.ctx(linkId);
      for (const m of await run.api.listModules(ctx.pl)) {
        const id = importedProjectId(integ.id, `module:${m.id}`);
        const ref = db.doc(`workspaces/${run.ws}/projects/${id}`);
        const lead = person(m.leadId);
        if (!(await ref.get()).exists) {
          await ref.set({
            id, name: m.name.slice(0, 120), key: null, description: m.description.slice(0, 100_000), icon: null, color: '#3F76FF',
            state: MODULE_STATE[m.state] ?? 'planned', health: 'none', leadId: lead, memberIds: lead ? [lead] : [], teamIds: [ctx.link.teamId],
            startDate: m.startDate, targetDate: m.targetDate, private: false, external: null, importedFrom: { provider: integ.provider, kind: 'module', id: m.id },
            issueCount: 0, completedIssueCount: 0, createdAt: t, updatedAt: t, archivedAt: m.archived ? t : null,
          });
        }
        run.count('modules');
        for (const rid of m.issueIds) {
          const lid = await local(run.ws, rid);
          if (!lid) continue;
          const issue = db.doc(`workspaces/${run.ws}/issues/${lid}`);
          const cur = (await issue.get()).get('projectId') as string | null;
          if (!cur) await issue.update({ projectId: id, ...sysWrite(integ.provider) });
          else if (cur !== id) run.skip(`Module ${m.name}`, 'An issue in several modules keeps its first project in vBot');
        }
      }
    }
  }
  return true;
}

async function phaseDocuments(run: Run): Promise<boolean> {
  const integ = run.loaded.integration;
  const scopes = run.api.documentScope === 'integration' ? [null] : run.linkIds.map((id) => run.ctx(id).pl);
  const maps = await run.ctx(run.linkIds[0]!).maps();
  for (const scope of scopes) {
    for (const d of await run.api.listDocuments(scope)) {
      const id = hashId('dc', `${integ.id}:${d.id}`);
      const ref = db.doc(`workspaces/${run.ws}/documents/${id}`);
      const cur = await ref.get();
      // Re-imports refresh the copy until someone edits it in vBot (version > 1).
      if (cur.exists && ((cur.get('version') as number) > 1 || (cur.get('importedFrom.updatedAt') as number) >= d.updatedAt)) continue;
      let projectId: string | null = null;
      if (d.remoteProjectId) {
        const p = await db.doc(`workspaces/${run.ws}/projects/${importedProjectId(integ.id, d.remoteProjectId)}`).get();
        if (p.exists) projectId = p.id;
      }
      const restricted = projectId ? (await db.doc(`workspaces/${run.ws}/projects/${projectId}`).get()).get('private') === true : false;
      const content = run.loaded.provider.toMarkdown(d.content);
      if (content.length > 500_000) { run.skip(`Document ${d.title}`, 'Longer than 500,000 characters'); continue; }
      const author = (d.authorId ? maps.userToMember.get(d.authorId) : undefined) ?? run.job.requestedBy;
      await ref.set({
        id, title: d.title.slice(0, 255), content, parentId: null, projectId, restricted, icon: null, issueIds: [],
        authorId: author, lastEditedBy: author, version: 1, createdAt: d.createdAt || now(), updatedAt: d.updatedAt || now(),
        archivedAt: d.archived ? (d.updatedAt || now()) : null, searchTokens: buildSearchTokens(d.title, content),
        importedFrom: { provider: integ.provider, id: d.id, updatedAt: d.updatedAt },
      });
      run.count('documents');
    }
  }
  return true;
}

const PER_LINK: Partial<Record<MigrationPhase, (run: Run) => Promise<boolean>>> = { issues: phaseIssues, extras: phaseExtras };
const ONCE: Partial<Record<MigrationPhase, (run: Run) => Promise<boolean>>> = { files: phaseFiles, projects: phaseProjects, documents: phaseDocuments };

/** One work slice under the lease. Saves the cursor (which re-triggers the next slice) unless finished. */
export async function runMigrationSlice(integrationId: string, budgetMs = 7 * 60_000): Promise<void> {
  const ref = migrations.doc(integrationId);
  const lockId = Math.random().toString(36).slice(2);
  const job = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const j = s.data() as MigrationJob | undefined;
    if (!j || j.state !== 'running' || j.lockUntil > now()) return null;
    tx.update(ref, { lockUntil: now() + LEASE_MS, lockId });
    return j;
  });
  if (!job) return;
  const statusRef = integrationRef(job.workspaceId, integrationId);
  const loaded = await loadIntegration(job.workspaceId, integrationId).catch(() => null);
  const finish = async (state: 'done' | 'failed', lastError: string | null) => {
    await ref.update({ state, lockUntil: 0, lockId: null, updatedAt: now() });
    if ((await statusRef.get()).exists) await statusRef.update({ 'migration.state': state, 'migration.phase': state === 'done' ? 'done' : job.phase, 'migration.finishedAt': now(), 'migration.lastError': lastError, 'migration.updatedAt': now() });
  };
  if (!loaded || !Object.keys(loaded.integration.links ?? {}).length) return finish('failed', 'The integration was disconnected or has no linked teams');
  if (!loaded.provider.migration) return finish('failed', 'This provider does not support a full import');
  const run = new Run(job.workspaceId, loaded, job, loaded.provider.migration, Date.now() + budgetMs);
  let error: string | null = null;
  let backoffUntil = 0;
  try {
    while (!run.timeUp && job.phase !== 'done') {
      const perLink = PER_LINK[job.phase];
      const step = perLink ?? ONCE[job.phase]!;
      let finished: boolean;
      try {
        finished = await step(run);
      } catch (e) {
        if (!(e instanceof UnsupportedError)) throw e;
        run.skip(job.phase, e.message);
        finished = true;
      }
      if (!finished) break;
      job.page = null;
      if (perLink && job.linkIdx + 1 < run.linkIds.length) { job.linkIdx++; continue; }
      job.linkIdx = 0;
      job.phase = MIGRATION_PHASES[MIGRATION_PHASES.indexOf(job.phase) + 1]!;
    }
  } catch (e) {
    // Rate limited: keep the cursor and let the scheduler resume after the provider's window.
    if (e instanceof ProviderError && e.rateLimited) backoffUntil = now() + Math.max(60_000, e.retryAfterMs ?? 60_000);
    else error = errorMessage(e);
  }
  const patch: Record<string, unknown> = {
    'migration.phase': job.phase, 'migration.updatedAt': now(), 'migration.lastError': error,
    'migration.skippedTotal': FieldValue.increment(run.skipped.length),
  };
  for (const [k, n] of Object.entries(run.counts)) patch[`migration.counts.${k}`] = FieldValue.increment(n);
  if (run.skipped.length) {
    const cur = ((await statusRef.get()).get('migration.skipped') as IntegrationMigration['skipped'] | undefined) ?? [];
    patch['migration.skipped'] = [...cur, ...run.skipped].slice(0, MAX_SKIPPED);
  }
  if ((await statusRef.get()).exists) await statusRef.update(patch);
  if (error && job.tick > 0 && (await ref.get()).get('lastErrorTick') === job.tick - 1) return finish('failed', error); // failed twice in a row
  if (job.phase === 'done') return finish('done', null);
  if (backoffUntil) {
    await ref.update({ phase: job.phase, linkIdx: job.linkIdx, page: job.page, lockUntil: backoffUntil, lockId: null, updatedAt: now() });
    return;
  }
  // Saving the cursor with a new tick re-triggers the next slice.
  await ref.update({
    phase: job.phase, linkIdx: job.linkIdx, page: job.page, tick: job.tick + 1, lockUntil: 0, lockId: null, updatedAt: now(),
    ...(error ? { lastErrorTick: job.tick } : {}),
  });
}

/** Scheduler backstop: restarts jobs whose trigger chain stopped (rate limits, crashes, expired leases). */
export async function kickStalledMigrations(): Promise<void> {
  const stalled = await migrations.where('state', '==', 'running').limit(20).get();
  for (const s of stalled.docs) {
    const j = s.data() as MigrationJob;
    if (j.lockUntil < now() && now() - j.updatedAt > 2 * 60_000) await s.ref.update({ tick: j.tick + 1, lockUntil: 0, updatedAt: now() });
  }
}
