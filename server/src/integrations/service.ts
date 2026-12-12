/**
 * Admin operations behind the `integrations` callable. Every action requires `integrations.manage` in the
 * target workspace (authorize() re-checks membership: the Admin SDK bypasses rules). API keys are
 * validated against the provider, sealed (crypto.ts) and never returned.
 */
import { randomBytes } from 'node:crypto';
import { FieldValue } from '@yg/localdb/admin';
import {
  integrationActionSchema, MAX_INTEGRATIONS_PER_WORKSPACE, suggestTeamKey, PLANE_CLOUD_API, publicWebhookUrl, MAX_LINKS_PER_INTEGRATION, PROVIDER_LABEL,
  type Integration, type IntegrationLink, type IntegrationProvider, type LinkScope,
} from '@yg/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { encryptionConfigured, open, seal } from './crypto.js';
import { errorMessage, flushStats, linkContext, loadIntegration, pullLink, syncMeta, type LoadedIntegration } from './engine.js';
import { migrations, startMigration } from './migration.js';
import { listGithubRepos, saveGrants } from './github.js';
import { fetchIdentity, oauthConfig, sealTokens, startGithub, startOAuth, takeFinished, takeGithubToken } from './oauth.js';
import { explicitPeople, listPeople, myAccounts, peopleRef, setPerson } from './people.js';
import { providerFactory } from './providers/index.js';
import { projectContext, projectSyncRef, pushProject } from './projects.js';
import { ProviderError, type Provider, type ProviderAuth, type RemoteTeam } from './providers/types.js';
import { visibleProject } from '../services/projects.js';
import { visibleTeam } from '../services/teams.js';
import { cursorRef, integrationRef, integrationsCol, metaRef, registry, secretRef, type StoredSecret } from './store.js';

const PERMISSION = 'integrations.manage';
const SELF_SERVICE = new Set(['myAccounts', 'linkMeStart', 'unlinkMe', 'oauthFinish', 'oauthOptions', 'pushProject']);

/** Whether members can prove their account by signing in (one-click app configured; Plane Cloud only). */
function canSelfLink(i: Integration): boolean {
  return !!(publicHookBase() && encryptionConfigured() && oauthConfig()[i.provider] && (i.provider === 'linear' || i.baseUrl === PLANE_CLOUD_API));
}

/** Public HTTPS origin that providers can deliver webhooks to (a tunnel set in YG_PUBLIC_URL), or null. */
export function publicHookBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.YG_PUBLIC_URL?.trim();
  return explicit && /^https:\/\/[a-z0-9.-]+$/i.test(explicit) ? explicit : null;
}

export const hookPath = (ws: string, integrationId: string, key: string) => `/hooks/integrations/${ws}/${integrationId}/${key}`;

function toAppError(e: unknown, provider: IntegrationProvider): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof ProviderError) {
    if (e.status === 401) return new AppError('invalid-argument', /reconnect/.test(e.message) ? e.message : `${PROVIDER_LABEL[provider]} rejected the API key`);
    if (e.status === 404) return new AppError('invalid-argument', `${PROVIDER_LABEL[provider]} workspace or item not found — check the details`);
    if (e.rateLimited) return new AppError('resource-exhausted', `${PROVIDER_LABEL[provider]} rate limit reached; try again in a minute`);
    return new AppError('failed-precondition', e.message);
  }
  if (e instanceof Error && e.name === 'TransportError') return new AppError('failed-precondition', e.message);
  console.error('Integration action failed', e instanceof Error ? e.message : e);
  return new AppError('internal', 'The integration request failed');
}

function buildProvider(integration: Integration, credential: string | ProviderAuth): Provider {
  const factory = providerFactory(integration.provider);
  if (!factory) throw new AppError('failed-precondition', 'This integration type is not available');
  return factory(integration, typeof credential === 'string' ? { token: credential, oauth: false } : credential);
}

async function loadOrThrow(ws: string, integrationId: string): Promise<LoadedIntegration> {
  const loaded = await loadIntegration(ws, integrationId);
  if (!loaded) throw new AppError('not-found', 'Integration not found');
  return loaded;
}

async function registerWebhook(provider: Provider, ws: string, integrationId: string, key: string, link: { remoteId: string; remoteKey: string } | null) {
  const base = publicHookBase();
  if (!base) return null;
  try {
    const hook = await provider.createWebhook(link, base + hookPath(ws, integrationId, key));
    if (!hook) return null;
    await secretRef(integrationId).update({ [`webhooks.${key}`]: { id: hook.id, secret: seal(hook.secret, `${ws}/${integrationId}/${key}`) } });
    return hook.id;
  } catch (e) {
    // Webhooks need admin rights in the other tool; polling still keeps things in sync.
    console.warn('Integration webhook registration failed', integrationId, errorMessage(e));
    return null;
  }
}

async function removeWebhook(provider: Provider | null, integrationId: string, key: string) {
  const secret = (await secretRef(integrationId).get()).data() as StoredSecret | undefined;
  const hook = secret?.webhooks?.[key];
  if (!hook) return;
  if (provider) await provider.deleteWebhook(hook.id).catch((e: unknown) => console.warn('Webhook removal failed', integrationId, errorMessage(e)));
  await secretRef(integrationId).update({ [`webhooks.${key}`]: FieldValue.delete() });
}

/** Validates the credential with the provider, then stores the integration, its sealed credential and registry entry. */
async function createIntegration(
  actor: Actor, ws: string,
  where: { provider: IntegrationProvider; workspaceSlug: string | null; baseUrl: string | null },
  auth: ProviderAuth, secretFields: (integrationId: string) => Partial<StoredSecret>, planeInstallationId?: string,
): Promise<Integration> {
  const count = await integrationsCol(ws).count().get();
  if (count.data().count >= MAX_INTEGRATIONS_PER_WORKSPACE) throw new AppError('resource-exhausted', 'Integration limit reached');
  const ref = integrationsCol(ws).doc();
  const t = now();
  const draft: Integration = {
    id: ref.id, provider: where.provider, name: '', account: { id: '', name: '', email: null },
    workspaceSlug: where.workspaceSlug, baseUrl: where.baseUrl, auth: auth.oauth ? 'oauth' : 'key',
    status: 'active', lastError: null, links: {}, createdBy: actor.uid, createdAt: t, updatedAt: t,
  };
  const provider = buildProvider(draft, auth);
  const me = await provider.whoami().catch((e: unknown) => { throw toAppError(e, where.provider); });
  const integration: Integration = { ...draft, name: me.orgName.slice(0, 120), account: { id: me.id, name: me.name.slice(0, 120), email: me.email } };
  const batch = db.batch();
  batch.create(ref, integration);
  batch.create(secretRef(ref.id), { workspaceId: ws, webhooks: {}, ...secretFields(ref.id) } satisfies StoredSecret);
  batch.create(registry.doc(ref.id), { workspaceId: ws, createdAt: t, ...(auth.oauth && me.orgId ? { linearOrgId: me.orgId } : {}), ...(planeInstallationId ? { planeInstallationId } : {}) });
  await batch.commit();
  // The person who connected with a key owns that account. One-click connections act as vBot itself (an app).
  if (me.id && !auth.oauth) await setPerson(ws, integration, me, actor.uid, 'self').catch(() => undefined);
  if (provider.webhookScope === 'integration') {
    const hookId = await registerWebhook(provider, ws, ref.id, 'workspace', null);
    await ref.update({ webhook: hookId ? 'active' : 'unavailable' });
  }
  await audit(ws, actor, 'integration.connected', 'integration', ref.id, { provider: where.provider, via: auth.oauth ? 'oauth' : 'key' });
  return (await ref.get()).data() as Integration; // no secrets live on this document
}

/**
 * A Plane installation id is enough to get a token for that workspace, so one already used by another vBot
 * workspace is only accepted from someone who manages integrations there too.
 */
async function assertInstallationFree(actor: Actor, ws: string, installationId: string) {
  const regs = await registry.where('planeInstallationId', '==', installationId).limit(20).get();
  for (const other of new Set(regs.docs.map((r) => r.get('workspaceId') as string))) {
    if (other === ws) continue;
    await authorize(actor, other, PERMISSION).catch(() => {
      throw new AppError('permission-denied', 'That Plane workspace is already connected to another vBot workspace');
    });
  }
}

/** A member signed in to Linear/Plane to prove an account: link it to them (it must belong to the connected workspace). */
async function finishIdentity(actor: Actor, ws: string, provider: IntegrationProvider, integrationId: string | null, token: string) {
  if (!integrationId) throw new AppError('invalid-argument', 'Missing integration');
  const loaded = await loadOrThrow(ws, integrationId);
  const label = PROVIDER_LABEL[provider];
  if (loaded.integration.provider !== provider) throw new AppError('invalid-argument', 'Integration mismatch');
  const me = await fetchIdentity(provider, token).catch((e: unknown) => { throw toAppError(e, provider); });
  const users = await loaded.provider.listUsers().catch((e: unknown) => { throw toAppError(e, provider); });
  if (!users.some((u) => u.id === me.id)) {
    throw new AppError('permission-denied', `${me.email ?? me.name} isn't a member of the ${label} workspace “${loaded.integration.name}”. Sign in with the account you use there.`);
  }
  const r = await setPerson(ws, loaded.integration, me, actor.uid, 'self');
  await audit(ws, actor, 'integration.person_linked', 'integration', integrationId, { remoteUserId: me.id });
  return { linked: { integrationId, provider, name: me.name, email: me.email }, ...r };
}

/** Creates a vBot team linked to a remote team / Plane project, mirrors its states and labels, and starts the import. */
async function linkRemote(
  actor: Actor, ws: string, loaded: LoadedIntegration, remote: RemoteTeam, input: { teamKey: string; teamName: string; private: boolean; scope?: LinkScope }, importMs: number,
): Promise<{ teamId: string; linkId: string; importing: boolean }> {
  const { integration, provider } = loaded;
    const teams = db.collection(`workspaces/${ws}/teams`);
    if (!(await teams.where('key', '==', input.teamKey).limit(1).get()).empty) throw new AppError('already-exists', `Team key ${input.teamKey} is already used`);
    if ((await teams.count().get()).data().count >= 200) throw new AppError('resource-exhausted', 'Team limit reached');

    const teamRef = teams.doc();
    const linkId = `l${randomBytes(6).toString('hex')}`;
    const t = now();
    const link: IntegrationLink = {
      id: linkId, remoteId: remote.id, remoteKey: remote.key.slice(0, 20), remoteName: remote.name.slice(0, 120), teamId: teamRef.id,
      createdAt: t, lastSyncAt: null, lastError: null, pulled: 0, pushed: 0, importing: true, webhook: 'none',
      ...(input.scope === 'mine' ? { scope: 'mine' as const, ownerUid: actor.uid } : { scope: 'team' as const }),
    };
    await db.runTransaction(async (tx) => {
      const memberRef = db.doc(`workspaces/${ws}/members/${actor.uid}`);
      const [member, current] = await Promise.all([tx.get(memberRef), tx.get(integrationRef(ws, integration.id))]);
      if (!current.exists) throw new AppError('not-found', 'Integration not found');
      tx.create(teamRef, {
        id: teamRef.id, key: input.teamKey, name: input.teamName, description: `Synced with ${PROVIDER_LABEL[integration.provider]} · ${remote.name}`.slice(0, 500),
        color: integration.provider === 'linear' ? '#5E6AD2' : '#3F76FF', icon: null, private: input.private, issueCounter: 0,
        cyclesEnabled: false, cycleDurationWeeks: 2, memberIds: input.private ? [actor.uid] : [], createdAt: t, updatedAt: t, archivedAt: null,
        integration: { provider: integration.provider, integrationId: integration.id, linkId },
      });
      tx.update(memberRef, { teamIds: [...new Set([...((member.get('teamIds') as string[] | undefined) ?? []), teamRef.id])].slice(0, 100) });
      tx.update(current.ref, { [`links.${linkId}`]: link, updatedAt: t });
    });
    await audit(ws, actor, 'integration.linked', 'integration', integration.id, { linkId, teamId: teamRef.id, remoteTeam: remote.key });

    const ctx = linkContext(ws, { integration: { ...integration, links: { ...integration.links, [linkId]: link } }, provider }, linkId)!;
    try {
      await syncMeta(ctx);
    } catch (e) {
      await flushStats(ctx, { lastError: errorMessage(e) });
      throw toAppError(e, integration.provider);
    }
    if (integration.auth === 'oauth' && integration.provider === 'linear' && oauthConfig().linear?.webhookSecret) {
      // Linear delivers to vBot's app-level webhook for every organization that approved the app.
      await integrationRef(ws, integration.id).update({ [`links.${linkId}.webhook`]: 'active' });
    } else if (provider.webhookScope === 'link') {
      const hookId = await registerWebhook(provider, ws, integration.id, linkId, link);
      await integrationRef(ws, integration.id).update({ [`links.${linkId}.webhook`]: hookId ? 'active' : 'unavailable' });
    } else {
      await integrationRef(ws, integration.id).update({ [`links.${linkId}.webhook`]: integration.webhook === 'active' ? 'active' : 'unavailable' });
    }
    // Import a first batch now; the scheduler continues large imports.
    const { done } = importMs <= 0 ? { done: false } : await pullLink(ctx, Date.now() + importMs).catch(async (e: unknown) => {
      await flushStats(ctx, { lastError: errorMessage(e) });
      return { done: false };
    });
    return { teamId: teamRef.id, linkId, importing: !done };
}

export async function integrationAction(actor: Actor, raw: unknown): Promise<unknown> {
  const input = parse(integrationActionSchema, raw);
  const ws = input.workspaceId;
  // Linking your own Linear/Plane accounts is open to members; everything else needs integrations.manage.
  // oauthFinish re-checks integrations.manage for "connect" consents below.
  const github = input.action === 'githubStart' || input.action === 'githubRepos';
  await authorize(actor, ws, github ? 'agents.manage' : SELF_SERVICE.has(input.action) ? 'issues.update' : PERMISSION);

  switch (input.action) {
    case 'connect': {
      if (!encryptionConfigured()) throw new AppError('failed-precondition', 'Integrations are not configured on this server (missing INTEGRATION_KEY secret)');
      if (input.provider === 'plane' && !publicWebhookUrl(input.baseUrl)) throw new AppError('invalid-argument', 'Use the public https:// address of your Plane instance');
      return createIntegration(actor, ws, {
        provider: input.provider,
        workspaceSlug: input.provider === 'plane' ? input.workspaceSlug : null,
        baseUrl: input.provider === 'plane' ? input.baseUrl : null,
      }, { token: input.apiKey, oauth: false }, (id) => ({ apiKey: seal(input.apiKey, `${ws}/${id}`) }));
    }

    case 'oauthOptions': {
      const base = publicHookBase();
      const cfg = oauthConfig();
      const ready = !!(base && encryptionConfigured());
      return {
        linear: ready && !!cfg.linear, plane: ready && !!cfg.plane,
        github: ready && cfg.github ? `https://github.com/apps/${cfg.github.appSlug}/installations/new` : null,
      };
    }

    case 'githubStart': {
      const base = publicHookBase();
      if (!base || !encryptionConfigured()) throw new AppError('failed-precondition', 'One-click GitHub connect is not available on this server');
      return startGithub(actor.uid, ws, base);
    }

    case 'githubRepos': {
      const base = publicHookBase();
      if (!base) throw new AppError('failed-precondition', 'One-click GitHub connect is not available on this server');
      const shared = await listGithubRepos(await takeGithubToken(actor.uid, ws, input.finishId, base));
      await saveGrants(ws, actor.uid, shared);
      return shared.map(({ installationId: _i, canPush: _p, ...repo }) => repo);
    }

    case 'oauthStart': {
      const base = publicHookBase();
      if (!base || !encryptionConfigured()) throw new AppError('failed-precondition', 'One-click connect is not available on this server; use an API key');
      if (input.integrationId) {
        const snap = await integrationRef(ws, input.integrationId).get();
        if (!snap.exists || snap.get('provider') !== input.provider) throw new AppError('not-found', 'Integration not found');
      }
      return startOAuth(actor.uid, ws, { provider: input.provider, integrationId: input.integrationId }, base);
    }

    case 'oauthFinish': {
      const base = publicHookBase();
      if (!base) throw new AppError('failed-precondition', 'One-click connect is not available on this server');
      const done = await takeFinished(actor.uid, ws, input.finishId, base).catch((e: unknown) => { throw toAppError(e, 'linear'); });
      if (done.purpose === 'identity') return finishIdentity(actor, ws, done.provider, done.integrationId, done.tokens.access);
      await authorize(actor, ws, PERMISSION);
      const auth = { token: done.tokens.access, oauth: true };
      const installation = done.tokens.installationId;
      if (installation) await assertInstallationFree(actor, ws, installation);
      if (done.integrationId) { // reconnect an existing integration
        const snap = await integrationRef(ws, done.integrationId).get();
        if (!snap.exists) throw new AppError('not-found', 'Integration not found');
        const integration = { ...(snap.data() as Integration), id: snap.id };
        if (integration.provider === 'plane' && done.workspaceSlug !== integration.workspaceSlug) {
          throw new AppError('invalid-argument', `You approved a different Plane workspace (${done.workspaceSlug})`);
        }
        const me = await buildProvider(integration, auth).whoami().catch((e: unknown) => { throw toAppError(e, integration.provider); });
        if (integration.provider === 'linear' && me.orgName !== integration.name) {
          throw new AppError('invalid-argument', `You approved a different Linear workspace (${me.orgName})`);
        }
        await secretRef(snap.id).update({ oauth: sealTokens(ws, snap.id, done.tokens), apiKey: FieldValue.delete(), refreshLockUntil: 0 });
        if (me.orgId) await registry.doc(snap.id).update({ linearOrgId: me.orgId });
        if (installation) await registry.doc(snap.id).update({ planeInstallationId: installation });
        await snap.ref.update({ auth: 'oauth', status: 'active', lastError: null, account: { id: me.id, name: me.name.slice(0, 120), email: me.email }, updatedAt: now() });
        await audit(ws, actor, 'integration.key_updated', 'integration', snap.id, { via: 'oauth' });
        return (await snap.ref.get()).data() as Integration;
      }
      return createIntegration(actor, ws, {
        provider: done.provider,
        workspaceSlug: done.provider === 'plane' ? done.workspaceSlug : null,
        baseUrl: done.provider === 'plane' ? PLANE_CLOUD_API : null,
      }, auth, (id) => ({ oauth: sealTokens(ws, id, done.tokens) }), installation);
    }

    case 'updateKey': {
      const snap = await integrationRef(ws, input.integrationId).get();
      if (!snap.exists) throw new AppError('not-found', 'Integration not found');
      const integration = { ...(snap.data() as Integration), id: snap.id };
      const me = await buildProvider(integration, input.apiKey).whoami().catch((e: unknown) => { throw toAppError(e, integration.provider); });
      if (integration.provider === 'linear' && me.orgName !== integration.name) {
        throw new AppError('invalid-argument', `This key belongs to a different Linear workspace (${me.orgName})`);
      }
      await secretRef(snap.id).update({ apiKey: seal(input.apiKey, `${ws}/${snap.id}`), oauth: FieldValue.delete() });
      await snap.ref.update({ auth: 'key', status: 'active', lastError: null, account: { id: me.id, name: me.name.slice(0, 120), email: me.email }, updatedAt: now() });
      await audit(ws, actor, 'integration.key_updated', 'integration', snap.id, {});
      return { ok: true };
    }

    case 'listRemoteTeams': {
      const { integration, provider } = await loadOrThrow(ws, input.integrationId);
      const teams = await provider.listTeams().catch((e: unknown) => { throw toAppError(e, integration.provider); });
      const linked = new Map(Object.values(integration.links ?? {}).map((l) => [l.remoteId, l.teamId]));
      return teams.slice(0, 200).map((t) => ({ ...t, linkedTeamId: linked.get(t.id) ?? null }));
    }

    case 'link': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      const { integration, provider } = loaded;
      if (Object.keys(integration.links ?? {}).length >= MAX_LINKS_PER_INTEGRATION) throw new AppError('resource-exhausted', 'Link limit reached for this integration');
      if (Object.values(integration.links ?? {}).some((l) => l.remoteId === input.remoteId)) throw new AppError('already-exists', 'That team is already linked');
      const remote = (await provider.listTeams().catch((e: unknown) => { throw toAppError(e, integration.provider); })).find((t) => t.id === input.remoteId);
      if (!remote) throw new AppError('not-found', `${PROVIDER_LABEL[integration.provider]} team not found`);
      return linkRemote(actor, ws, loaded, remote, input, 20_000);
    }

    case 'createRemoteTeam': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      const { integration, provider } = loaded;
      if (Object.keys(integration.links ?? {}).length >= MAX_LINKS_PER_INTEGRATION) throw new AppError('resource-exhausted', 'Link limit reached for this integration');
      if (!(await db.collection(`workspaces/${ws}/teams`).where('key', '==', input.teamKey).limit(1).get()).empty) throw new AppError('already-exists', `Team key ${input.teamKey} is already used`);
      const remote = await provider.createTeam(input.name, input.teamKey).catch((e: unknown) => { throw toAppError(e, integration.provider); });
      await audit(ws, actor, 'integration.remote_team_created', 'integration', integration.id, { remoteTeam: remote.key });
      return linkRemote(actor, ws, loaded, remote, { teamKey: input.teamKey, teamName: input.name, private: input.private, scope: input.scope }, 5_000);
    }

    case 'linkAll': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      const { integration, provider } = loaded;
      const linked = new Set(Object.values(integration.links ?? {}).map((l) => l.remoteId));
      const remotes = (await provider.listTeams().catch((e: unknown) => { throw toAppError(e, integration.provider); })).filter((t) => !linked.has(t.id));
      const room = Math.max(0, MAX_LINKS_PER_INTEGRATION - linked.size);
      const taken = (await db.collection(`workspaces/${ws}/teams`).select('key').limit(200).get()).docs.map((d) => String(d.get('key')));
      const deadline = Date.now() + 80_000;
      const out: { remote: string; teamId?: string; error?: string }[] = [];
      for (const remote of remotes.slice(0, Math.min(room, 20))) {
        if (Date.now() > deadline) break;
        const teamKey = suggestTeamKey(remote.key, taken, integration.provider);
        taken.push(teamKey);
        try {
          const current = await loadOrThrow(ws, integration.id); // links changed by the previous iteration
          const r = await linkRemote(actor, ws, current, remote, { teamKey, teamName: remote.name.slice(0, 80) || remote.key, private: false, scope: input.scope }, 0);
          out.push({ remote: remote.name, teamId: r.teamId });
        } catch (e) {
          out.push({ remote: remote.name, error: e instanceof AppError ? e.message : errorMessage(e) });
        }
      }
      return { linked: out, remaining: Math.max(0, remotes.length - out.length) };
    }

    case 'pushProject': {
      const ctx = await authorize(actor, ws, 'projects.update');
      const project = await visibleProject(ctx, input.projectId);
      const team = await visibleTeam(ctx, input.teamId);
      const loaded = await loadOrThrow(ws, input.integrationId);
      if (!Object.values(loaded.integration.links ?? {}).some((l) => l.teamId === team.id)) throw new AppError('failed-precondition', `That team isn't linked to ${PROVIDER_LABEL[loaded.integration.provider]}`);
      if (project.external) throw new AppError('already-exists', 'This project is already synced');
      const pctx = await projectContext(ws, loaded);
      if (!pctx) throw new AppError('failed-precondition', `${PROVIDER_LABEL[loaded.integration.provider]} has no projects to sync with — create a team for it instead`);
      const external = await pushProject(pctx, project.id, team.id).catch((e: unknown) => { throw toAppError(e, loaded.integration.provider); });
      await audit(ws, actor, 'integration.project_pushed', 'project', project.id, { integrationId: loaded.integration.id });
      return { external };
    }

    case 'unlink': {
      const snap = await integrationRef(ws, input.integrationId).get();
      const link = (snap.get('links') as Record<string, IntegrationLink> | undefined)?.[input.linkId];
      if (!snap.exists || !link) throw new AppError('not-found', 'Link not found');
      const loaded = await loadIntegration(ws, snap.id).catch(() => null);
      await removeWebhook(loaded?.provider ?? null, snap.id, input.linkId);
      await snap.ref.update({ [`links.${input.linkId}`]: FieldValue.delete(), updatedAt: now() });
      await db.doc(`workspaces/${ws}/teams/${link.teamId}`).update({ integration: FieldValue.delete() }).catch(() => undefined);
      await cursorRef(snap.id, input.linkId).delete();
      await audit(ws, actor, 'integration.unlinked', 'integration', snap.id, { linkId: input.linkId, teamId: link.teamId });
      return { ok: true };
    }

    case 'sync': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      if (loaded.integration.status !== 'active') throw new AppError('failed-precondition', loaded.integration.lastError ?? 'Integration needs attention');
      const ids = input.linkId ? [input.linkId] : Object.keys(loaded.integration.links ?? {});
      const deadline = Date.now() + 45_000;
      const result: Record<string, { done: boolean; error: string | null }> = {};
      for (const id of ids) {
        const ctx = linkContext(ws, loaded, id);
        if (!ctx) throw new AppError('not-found', 'Link not found');
        try {
          result[id] = { ...(await pullLink(ctx, deadline)), error: null };
        } catch (e) {
          await flushStats(ctx, { lastError: errorMessage(e) });
          result[id] = { done: false, error: errorMessage(e) };
        }
      }
      return result;
    }

    case 'listPeople': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      return listPeople(ws, loaded).catch((e: unknown) => { throw toAppError(e, loaded.integration.provider); });
    }

    case 'setPerson': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      const people = await listPeople(ws, loaded).catch((e: unknown) => { throw toAppError(e, loaded.integration.provider); });
      const person = people.find((p) => p.remoteUserId === input.remoteUserId);
      if (!person) throw new AppError('not-found', `That ${PROVIDER_LABEL[loaded.integration.provider]} person was not found`);
      if (input.uid) {
        const m = await db.doc(`workspaces/${ws}/members/${input.uid}`).get();
        if (!m.exists || m.get('deactivated')) throw new AppError('not-found', 'Member not found');
      }
      const r = await setPerson(ws, loaded.integration, { id: person.remoteUserId, name: person.name, email: person.email }, input.uid, 'admin');
      await audit(ws, actor, 'integration.person_matched', 'integration', loaded.integration.id, { remoteUserId: input.remoteUserId, uid: input.uid });
      return r;
    }

    case 'myAccounts':
      return myAccounts(ws, actor.uid, canSelfLink);

    case 'linkMeStart': {
      const snap = await integrationRef(ws, input.integrationId).get();
      if (!snap.exists) throw new AppError('not-found', 'Integration not found');
      const integration = { ...(snap.data() as Integration), id: snap.id };
      if (!canSelfLink(integration)) throw new AppError('failed-precondition', `Signing in with ${PROVIDER_LABEL[integration.provider]} isn't available here; ask an admin to match your account`);
      return startOAuth(actor.uid, ws, { provider: integration.provider, integrationId: integration.id, purpose: 'identity' }, publicHookBase()!);
    }

    case 'unlinkMe': {
      const explicit = await explicitPeople(ws, input.integrationId);
      if (explicit[input.remoteUserId]?.uid !== actor.uid) throw new AppError('not-found', 'That account is not linked to you');
      await peopleRef(input.integrationId).update({ [`people.${input.remoteUserId}`]: FieldValue.delete() });
      await audit(ws, actor, 'integration.person_unlinked', 'integration', input.integrationId, { remoteUserId: input.remoteUserId });
      return { ok: true };
    }

    case 'migrate': {
      const loaded = await loadOrThrow(ws, input.integrationId);
      if (loaded.integration.status !== 'active') throw new AppError('failed-precondition', loaded.integration.lastError ?? 'Integration needs attention');
      if (!Object.keys(loaded.integration.links ?? {}).length) throw new AppError('failed-precondition', 'Link at least one team first — everything is imported into the linked teams');
      if (!loaded.provider.migration) throw new AppError('failed-precondition', `${PROVIDER_LABEL[loaded.integration.provider]} doesn't support a full import`);
      const status = await startMigration(ws, loaded.integration, actor.uid);
      await audit(ws, actor, 'integration.migration_started', 'integration', loaded.integration.id, {});
      return status;
    }

    case 'disconnect': {
      const snap = await integrationRef(ws, input.integrationId).get();
      if (!snap.exists) throw new AppError('not-found', 'Integration not found');
      const integration = { ...(snap.data() as Integration), id: snap.id };
      const loaded = await loadIntegration(ws, snap.id).catch(() => null);
      for (const key of [...Object.keys(integration.links ?? {}), 'workspace']) await removeWebhook(loaded?.provider ?? null, snap.id, key);
      const batch = db.batch();
      for (const link of Object.values(integration.links ?? {})) {
        batch.update(db.doc(`workspaces/${ws}/teams/${link.teamId}`), { integration: FieldValue.delete() });
        batch.delete(cursorRef(snap.id, link.id));
      }
      batch.delete(snap.ref);
      batch.delete(secretRef(snap.id));
      batch.delete(metaRef(snap.id));
      batch.delete(registry.doc(snap.id));
      batch.delete(peopleRef(snap.id));
      batch.delete(cursorRef(snap.id, 'projects'));
      batch.delete(migrations.doc(snap.id));
      // Synced projects stay in vBot as ordinary projects.
      const synced = await db.collection(`workspaces/${ws}/projects`).where('external.integrationId', '==', snap.id).limit(400).get();
      for (const p of synced.docs) {
        batch.update(p.ref, { external: null });
        batch.delete(projectSyncRef(ws, p.id));
      }
      await batch.commit();
      await audit(ws, actor, 'integration.disconnected', 'integration', snap.id, { provider: integration.provider });
      return { ok: true };
    }
  }
}

/** Decrypts a webhook signing secret for the hook endpoint. */
export async function webhookSecretFor(ws: string, integrationId: string, key: string): Promise<string | null> {
  const s = (await secretRef(integrationId).get()).data() as StoredSecret | undefined;
  const hook = s && s.workspaceId === ws ? s.webhooks?.[key] : undefined;
  return hook ? open(hook.secret, `${ws}/${integrationId}/${key}`) : null;
}
