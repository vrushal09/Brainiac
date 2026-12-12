/**
 * Server handlers for Linear / Plane sync:
 *  - `integrations`: admin callable (connect, link, sync, unlink, disconnect)
 *  - `integrationHook`: signed webhook receiver → inbox
 *  - `integrationInbox`: processes webhook deliveries (re-reads the remote item; payloads are only hints)
 *  - `integrationSync`: polls every 5 minutes and retries failed work
 *  - `onIntegrationIssueWritten` / `onIntegrationCommentWritten` / `onIntegrationProjectWritten`: push vBot changes out
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { onCall, onRequest, HttpsError, type Request, type Response } from '../platform/https.js';
import { onDocumentCreated, onDocumentWritten } from '../platform/events.js';
import { onSchedule } from '../platform/events.js';
import type { Issue, IntegrationLink, Project } from '@yg/domain';
import { auth, db, now, REGION } from '../core/admin.js';
import { toHttpsError } from '../core/errors.js';
import { rateLimit } from '../core/ratelimit.js';
import { sha256 } from './crypto.js';
import { flushStats, linkContext, loadIntegration, pullLink, pullRemoteIssueById, reportError, syncIssue } from './engine.js';
import { oauthCallback, oauthConfig } from './oauth.js';
import { projectContext, projectSyncRef, pullProjects, pullRemoteProject, retryPendingProjects, syncProject } from './projects.js';
import { integrationAction, publicHookBase, webhookSecretFor } from './service.js';
import { inbox, registry, syncStates, type SyncState } from './store.js';
import { kickStalledMigrations, runMigrationSlice } from './migration.js';
import { refreshFromWebhook } from '../services/pull-requests.js';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const REMOTE_ID = /^[A-Za-z0-9-]{1,64}$/;

export const integrations = onCall({ region: REGION, maxInstances: 3, timeoutSeconds: 120, memory: '512MiB' }, async (req) => {
  const raw = /^Bearer ([^\s,]+)$/i.exec(req.rawRequest.get('Authorization') ?? '')?.[1];
  if (!req.auth || !raw) throw new HttpsError('unauthenticated', 'Sign in required');
  let uid: string;
  let email: string | null;
  try {
    const token = await auth.verifyIdToken(raw, true);
    uid = token.uid;
    email = token.email ?? null;
  } catch {
    throw new HttpsError('unauthenticated', 'Invalid or expired session');
  }
  try {
    await rateLimit(`call:integrations:${uid}`, 30, 60_000);
    return await integrationAction({ uid, email, via: 'web' }, req.data);
  } catch (e) {
    throw toHttpsError(e);
  }
});

function verify(secret: string, raw: Buffer, signature: string): boolean {
  const expected = Buffer.from(createHmac('sha256', secret).update(raw).digest('hex'));
  const given = Buffer.from(signature.trim().toLowerCase());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export type Delivery = { remoteIssueId: string; projectId: string | null } | { remoteProjectId: string };

/** What a delivery is about: the remote issue id and (Plane) its project, or a Linear project. Payload fields are hints only. */
export function parseDelivery(body: Record<string, unknown>): Delivery | null {
  const data = (body.data ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && REMOTE_ID.test(v) ? v : null);
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  if (typeof body.type === 'string') { // Linear
    if (body.type === 'Issue') return str(data.id) ? { remoteIssueId: str(data.id)!, projectId: str(data.teamId) } : null;
    if (body.type === 'Project') return str(data.id) ? { remoteProjectId: str(data.id)! } : null;
    if (body.type === 'Comment') {
      const id = str(data.issueId) ?? str(obj(data.issue).id);
      return id ? { remoteIssueId: id, projectId: null } : null;
    }
    return null;
  }
  const event = String(body.event ?? body.entity_type ?? '');
  const projectId = str(data.project_id) ?? str(data.project) ?? str(obj(data.project).id);
  if (/comment/i.test(event)) {
    const id = str(data.work_item_id) ?? str(data.issue_id) ?? str(data.issue) ?? str(obj(data.issue).id);
    return id ? { remoteIssueId: id, projectId } : null;
  }
  if (/workitem|issue/i.test(event)) {
    const id = str(data.id) ?? str(body.entity_id);
    return id ? { remoteIssueId: id, projectId } : null;
  }
  return null;
}

export const integrationHook = onRequest({ region: REGION, maxInstances: 3 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (/\/integrations\/oauth\/callback\/?$/.test(req.path)) {
    const base = publicHookBase();
    if (req.method !== 'GET' || !base) { res.status(404).end(); return; }
    await oauthCallback(req, res, base);
    return;
  }
  if (/\/integrations\/linear-app\/?$/.test(req.path)) { await linearAppHook(req, res); return; }
  if (/\/integrations\/github\/?$/.test(req.path)) { await githubHook(req, res); return; }
  const m = /\/integrations\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,64})\/?$/.exec(req.path);
  if (req.method !== 'POST' || !m) { res.status(404).end(); return; }
  const [, ws, integrationId, key] = m as unknown as [string, string, string, string];
  const raw = req.rawBody;
  if (!raw?.length || raw.length > 1_000_000) { res.status(400).end(); return; }
  const secret = await webhookSecretFor(ws, integrationId, key).catch(() => null);
  if (!secret) { res.status(404).end(); return; }
  const signature = req.get('Linear-Signature') ?? req.get('X-Plane-Signature') ?? '';
  if (!verify(secret, raw, signature)) { res.status(401).end(); return; }
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>; } catch { res.status(400).end(); return; }
  const ts = Number(body.webhookTimestamp);
  if (Number.isFinite(ts) && Math.abs(Date.now() - ts) > 60_000) { res.status(401).end(); return; } // Linear replay window
  const target = parseDelivery(body);
  if (target) {
    const delivery = req.get('Linear-Delivery') ?? req.get('X-Plane-Delivery') ?? sha256(raw.toString('utf8'));
    const t = now();
    await inbox.doc(sha256(`${integrationId}:${delivery}`).slice(0, 40)).create({
      workspaceId: ws, integrationId, key, ...target, createdAt: t, expireAt: new Date(t + 86_400_000),
    }).catch((e: unknown) => { if ((e as { code?: number }).code !== 6) throw e; });
  }
  res.status(200).json({ ok: true });
});

/** vBot's GitHub App webhook: a pull request or its checks changed. */
async function githubHook(req: Request, res: Response) {
  const secret = oauthConfig().github?.webhookSecret;
  const raw = req.rawBody;
  if (req.method !== 'POST' || !secret) { res.status(404).end(); return; }
  if (!raw?.length || raw.length > 1_000_000) { res.status(400).end(); return; }
  if (!verify(secret, raw, (req.get('X-Hub-Signature-256') ?? '').replace(/^sha256=/, ''))) { res.status(401).end(); return; }
  let body: GithubDelivery;
  try { body = JSON.parse(raw.toString('utf8')) as GithubDelivery; } catch { res.status(400).end(); return; }
  const slug = body.repository?.full_name;
  const numbers = body.pull_request ? [body.pull_request.number] : (body.check_suite ?? body.check_run)?.pull_requests?.map((p) => p.number) ?? [];
  if (slug && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) {
    for (const n of numbers.slice(0, 5)) if (Number.isInteger(n)) await refreshFromWebhook(slug, n!);
  }
  res.status(200).json({ ok: true });
}

interface GithubDelivery {
  repository?: { full_name?: string };
  pull_request?: { number?: number };
  check_suite?: { pull_requests?: { number?: number }[] };
  check_run?: { pull_requests?: { number?: number }[] };
}

/**
 * Linear app-level webhook (configured once on vBot's Linear OAuth app). Linear sends every organization that
 * approved the app here; the organization id routes the delivery to the vBot integrations connected to it.
 */
async function linearAppHook(req: Request, res: Response) {
  const secret = oauthConfig().linear?.webhookSecret;
  const raw = req.rawBody;
  if (req.method !== 'POST' || !secret) { res.status(404).end(); return; }
  if (!raw?.length || raw.length > 1_000_000) { res.status(400).end(); return; }
  if (!verify(secret, raw, req.get('Linear-Signature') ?? '')) { res.status(401).end(); return; }
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>; } catch { res.status(400).end(); return; }
  const ts = Number(body.webhookTimestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 60_000) { res.status(401).end(); return; }
  const org = typeof body.organizationId === 'string' && REMOTE_ID.test(body.organizationId) ? body.organizationId
    : typeof (body.data as { organizationId?: unknown } | undefined)?.organizationId === 'string' ? String((body.data as { organizationId: string }).organizationId) : null;
  if (!org || !REMOTE_ID.test(org)) { res.status(200).json({ ok: true }); return; }
  const regs = await registry.where('linearOrgId', '==', org).limit(20).get();
  const t = now();
  if (body.type === 'OAuthApp' && body.action === 'revoked') {
    await Promise.all(regs.docs.map((r) => db.doc(`workspaces/${r.get('workspaceId') as string}/integrations/${r.id}`)
      .update({ status: 'error', lastError: 'vBot was removed from Linear — reconnect', updatedAt: t }).catch(() => undefined)));
    res.status(200).json({ ok: true });
    return;
  }
  const target = parseDelivery(body);
  if (target) {
    const delivery = req.get('Linear-Delivery') ?? sha256(raw.toString('utf8'));
    await Promise.all(regs.docs.map((r) => inbox.doc(sha256(`${r.id}:${delivery}`).slice(0, 40)).create({
      workspaceId: r.get('workspaceId') as string, integrationId: r.id, key: 'workspace', ...target, createdAt: t, expireAt: new Date(t + 86_400_000),
    }).catch((e: unknown) => { if ((e as { code?: number }).code !== 6) throw e; })));
  }
  res.status(200).json({ ok: true });
}

export const integrationInbox = onDocumentCreated(
  { document: '_server/integrationInbox/items/{id}', region: REGION, maxInstances: 5, timeoutSeconds: 120 },
  async (event) => {
    const d = event.data?.data() as { workspaceId: string; integrationId: string; key: string; remoteIssueId?: string; projectId: string | null; remoteProjectId?: string } | undefined;
    if (!d || !ID.test(d.workspaceId) || !ID.test(d.integrationId)) return;
    const loaded = await loadIntegration(d.workspaceId, d.integrationId);
    if (!loaded || loaded.integration.status !== 'active') return;
    if (d.remoteProjectId) {
      if (!REMOTE_ID.test(d.remoteProjectId)) return;
      try {
        const pctx = await projectContext(d.workspaceId, loaded);
        const remote = pctx ? await pctx.api.getProject(d.remoteProjectId) : null;
        if (pctx && remote) await pullRemoteProject(pctx, remote);
      } catch (e) {
        console.warn('Project delivery failed (the next poll retries)', e instanceof Error ? e.message : e);
      } finally {
        await event.data?.ref.delete().catch(() => undefined);
      }
      return;
    }
    if (!d.remoteIssueId || !REMOTE_ID.test(d.remoteIssueId)) return;
    const links = Object.values(loaded.integration.links ?? {}) as IntegrationLink[];
    let linkId = d.key !== 'workspace' ? d.key : links.find((l) => l.remoteId === d.projectId)?.id;
    if (!linkId) {
      const local = await db.collection(`workspaces/${d.workspaceId}/issues`).where('external.id', '==', d.remoteIssueId).limit(1).get();
      linkId = (local.docs[0]?.get('external') as Issue['external'])?.linkId;
    }
    const ctx = linkId ? linkContext(d.workspaceId, loaded, linkId) : null;
    if (!ctx) return;
    try {
      await pullRemoteIssueById(ctx, d.remoteIssueId);
    } catch (e) {
      await reportError(ctx, e); // the next poll picks it up
    } finally {
      await flushStats(ctx);
      await event.data?.ref.delete().catch(() => undefined);
    }
  },
);

export const integrationSync = onSchedule(
  { schedule: 'every 5 minutes', region: REGION, timeoutSeconds: 300, memory: '512MiB', maxInstances: 1 },
  async () => {
    const deadline = Date.now() + 240_000;
    const regs = (await registry.limit(200).get()).docs.sort(() => Math.random() - 0.5);
    for (const r of regs) {
      if (Date.now() > deadline) break;
      const ws = r.get('workspaceId') as string;
      const loaded = await loadIntegration(ws, r.id).catch(() => null);
      if (!loaded || loaded.integration.status !== 'active') continue;
      // Projects first, so issues moved into a new project find it.
      try {
        const pctx = await projectContext(ws, loaded);
        if (pctx) await pullProjects(pctx, Math.min(deadline, Date.now() + 30_000));
      } catch (e) {
        console.warn('Project poll failed', r.id, e instanceof Error ? e.message : e);
      }
      for (const linkId of Object.keys(loaded.integration.links ?? {})) {
        const ctx = linkContext(ws, loaded, linkId);
        if (!ctx || Date.now() > deadline) continue;
        try {
          await pullLink(ctx, Math.min(deadline, Date.now() + 60_000));
        } catch (e) {
          await reportError(ctx, e);
        }
      }
    }
    await kickStalledMigrations().catch((e: unknown) => console.warn('Migration kick failed', e instanceof Error ? e.message : e));
    await retryPendingProjects(deadline).catch((e: unknown) => console.warn('Project retry failed', e instanceof Error ? e.message : e));
    // Retry work that failed earlier (rate limits, outages), oldest first within the page.
    const pending = await syncStates.where('pending', '==', true).limit(100).get();
    for (const p of pending.docs) {
      if (Date.now() > deadline) break;
      const s = p.data() as SyncState;
      if (s.retryAt > now() || s.lockUntil > now()) continue;
      await syncIssue(s.workspaceId, s.issueId, s.needs ?? {}).catch((e: unknown) => console.error('Integration retry failed', p.id, e instanceof Error ? e.message : e));
    }
  },
);

const SYNCED: (keyof Issue)[] = ['title', 'description', 'statusId', 'priority', 'assigneeIds', 'labelIds', 'dueDate', 'startDate', 'estimate', 'parentId', 'projectId', 'archivedAt', 'deletedAt'];

export const onIntegrationIssueWritten = onDocumentWritten(
  { document: 'workspaces/{ws}/issues/{issueId}', region: REGION, maxInstances: 3, timeoutSeconds: 120 },
  async (event) => {
    const { ws, issueId } = event.params;
    const before = event.data?.before.data() as (Issue & { lastVia?: string }) | undefined;
    const after = event.data?.after.data() as (Issue & { lastVia?: string }) | undefined;
    if (!after || after.lastVia === 'integration' || after.draft) return; // our own writes never echo back
    if (before && !SYNCED.some((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null))) return;
    if (!after.external) {
      if (before) return; // only new issues in a mirrored team start a remote create
      const team = await db.doc(`workspaces/${ws}/teams/${after.teamId}`).get();
      if (!team.get('integration')) return;
    }
    await syncIssue(ws, issueId, { push: true });
  },
);

export const onIntegrationCommentWritten = onDocumentWritten(
  { document: 'workspaces/{ws}/issues/{issueId}/comments/{commentId}', region: REGION, maxInstances: 3, timeoutSeconds: 120 },
  async (event) => {
    const { ws, issueId } = event.params;
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!after) return;
    if (!before && after.via === 'integration') return; // imported from the remote side
    if (before && before.body === after.body && before.deletedAt === after.deletedAt) return; // e.g. `external` recorded
    const issue = await db.doc(`workspaces/${ws}/issues/${issueId}`).get();
    if (!issue.get('external')) return;
    await syncIssue(ws, issueId, { comments: true });
  },
);

const PROJECT_SYNCED: (keyof Project)[] = ['name', 'description', 'state', 'leadId', 'startDate', 'targetDate', 'teamIds'];

export const onIntegrationProjectWritten = onDocumentWritten(
  { document: 'workspaces/{ws}/projects/{projectId}', region: REGION, maxInstances: 3, timeoutSeconds: 120 },
  async (event) => {
    const { ws, projectId } = event.params;
    const before = event.data?.before.data() as Project | undefined;
    const after = event.data?.after.data() as Project | undefined;
    // Only synced projects, and only when a synced field changed (counters and `external` don't count).
    if (!before || !after?.external || !after.external.url) return;
    if (!PROJECT_SYNCED.some((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null))) return;
    const loaded = await loadIntegration(ws, after.external.integrationId);
    if (!loaded || loaded.integration.status !== 'active') return;
    const pctx = await projectContext(ws, loaded);
    if (!pctx) return;
    // Echo-safe: only fields that differ from the last synced snapshot are sent.
    await syncProject(pctx, projectId).catch(async (e: unknown) => {
      console.warn('Project push failed (the scheduler retries)', e instanceof Error ? e.message : e);
      await projectSyncRef(ws, projectId).update({ pending: true }).catch(() => undefined);
    });
  },
);

/** "Import everything": one slice per cursor save (`tick` change); see migration.ts. */
export const integrationMigrate = onDocumentWritten(
  { document: '_server/integrationMigrations/items/{id}', region: REGION, timeoutSeconds: 540, memory: '1GiB', maxInstances: 5 },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!after || after.state !== 'running' || before?.tick === after.tick) return;
    await runMigrationSlice(event.params.id);
  },
);
