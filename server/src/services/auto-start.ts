/**
 * A task assigned to someone who connected an AI agent (docs/AGENT_RUNS.md): pick the repository,
 * then start the run or ask first. One automatic attempt per task.
 *
 *   agentPrefs/{uid}     — the person's choice (off / ask / auto)
 *   agentPicks/{issueId} — a repository question waiting for that person's PC (server only)
 */
import {
  deviceOnline, idSchema, MAX_AUTO_QUEUED, normalizeAgentPriority, parseRepositoryPick, pickAgentByPriority, pickRepository,
  repositoryPickPrompt, userAgentPriority, type AgentKind, type AgentPref, type AgentRepo, type AgentRun, type AutoStartMode, type Device, type Issue,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, canSeeTeam, isWorkspacePaused, loadWorkspaceContext, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { briefsCol, devicesCol, notify, prepareDispatch, reposCol, runsCol, type DeviceActor } from './agents.js';

type Assigned = Issue & { teamPrivate?: boolean; lastVia?: string; importedBacklog?: boolean; backfilledAt?: number };

const prefsRef = (ws: string, uid: string) => db.doc(`workspaces/${ws}/agentPrefs/${uid}`);
const picksCol = (ws: string) => db.collection(`workspaces/${ws}/agentPicks`);
const issueDoc = (ws: string, id: string) => db.doc(`workspaces/${ws}/issues/${id}`);
/** A task created longer ago than this, arriving from anywhere but a sync, is a restore or an import. */
const FRESH_MS = 10 * 60_000;

export async function setAutoStart(actor: Actor, ws: string, mode: AutoStartMode, agent: AgentKind) {
  if (actor.token) throw new AppError('permission-denied', 'This needs a signed-in Brainiac session');
  await authorize(actor, ws, 'agents.run');
  await db.runTransaction(async (tx) => {
    const old = (await tx.get(prefsRef(ws, actor.uid))).data() as AgentPref | undefined;
    const t = now();
    // Turning it on never picks up what was assigned before.
    const enabledAt = old && old.mode !== 'off' ? old.enabledAt : t;
    const priority = old?.priority?.length
      ? normalizeAgentPriority([agent, ...old.priority])
      : undefined;
    tx.set(prefsRef(ws, actor.uid), {
      userId: actor.uid, mode, agent, enabledAt, updatedAt: t,
      ...(priority ? { priority } : {}),
      ...(old?.maxParallel ? { maxParallel: old.maxParallel } : {}),
    } satisfies AgentPref);
  });
  await audit(ws, actor, 'agent_auto_start.set', 'member', actor.uid, { mode, agent });
  return { ok: true as const };
}

/** Saves the person's preferred agent order (1st is tried first; next ones take over on usage limit). */
export async function setAgentPriority(actor: Actor, ws: string, priority: AgentKind[]) {
  if (actor.token) throw new AppError('permission-denied', 'This needs a signed-in Brainiac session');
  await authorize(actor, ws, 'agents.run');
  const next = normalizeAgentPriority(priority);
  await db.runTransaction(async (tx) => {
    const old = (await tx.get(prefsRef(ws, actor.uid))).data() as AgentPref | undefined;
    const t = now();
    tx.set(prefsRef(ws, actor.uid), {
      userId: actor.uid, mode: 'off', enabledAt: t, ...old, agent: next[0]!, priority: next, updatedAt: t,
    } satisfies AgentPref);
  });
  await audit(ws, actor, 'agent_priority.set', 'member', actor.uid, { priority: next });
  return { ok: true as const };
}

/** How many of the person's runs work at once; the rest wait in the queue. */
export async function setWorkers(actor: Actor, ws: string, maxParallel: number) {
  if (actor.token) throw new AppError('permission-denied', 'This needs a signed-in Brainiac session');
  await authorize(actor, ws, 'agents.run');
  await db.runTransaction(async (tx) => {
    const old = (await tx.get(prefsRef(ws, actor.uid))).data() as AgentPref | undefined;
    const t = now();
    // Without a saved choice, automatic start stays off.
    tx.set(prefsRef(ws, actor.uid), { userId: actor.uid, mode: 'off', agent: 'claude', enabledAt: t, ...old, maxParallel, updatedAt: t } satisfies AgentPref);
  });
  await audit(ws, actor, 'agent_workers.set', 'member', actor.uid, { maxParallel });
  return { ok: true as const };
}

async function tell(ws: string, uid: string, issue: { id: string; identifier: string }, title: string) {
  await db.runTransaction(async (tx) => notify(tx, ws, [uid], { issueId: issue.id, identifier: issue.identifier }, title, now()));
}

const open = (i: Assigned) => !i.draft && i.archivedAt == null && i.deletedAt == null && i.statusCategory !== 'completed' && i.statusCategory !== 'canceled';

/** Called for every issue write. */
export async function onAssignment(ws: string, issueId: string, before: Partial<Assigned> | undefined, after: Partial<Assigned> | undefined) {
  if (!after) return;
  const was = before?.assigneeIds ?? [];
  const is = after.assigneeIds ?? [];
  const removed = was.filter((u) => !is.includes(u));
  if (removed.length) await withdraw(ws, issueId, removed);
  const added = is.filter((u) => !was.includes(u)).slice(0, 10);
  if (!added.length) return;
  const issue = { ...(after as Assigned), id: issueId };
  if (!open(issue)) return;
  // Old assignments showing up are not new work: first imports, account linking, restores.
  if (before && (before as Assigned).backfilledAt !== issue.backfilledAt) return;
  if (!before && (issue.importedBacklog || (issue.lastVia !== 'integration' && now() - (issue.createdAt ?? 0) > FRESH_MS))) return;
  if (await isWorkspacePaused(ws)) return;
  for (const uid of added) {
    const pref = (await prefsRef(ws, uid).get()).data() as AgentPref | undefined;
    if (!pref || pref.mode === 'off') continue;
    await consider(ws, issue, uid, pref);
    return; // one run per task
  }
}

/** Unassigning stops a run that started by itself and hasn't been picked up yet. */
async function withdraw(ws: string, issueId: string, removed: string[]) {
  const briefRef = briefsCol(ws).doc(issueId);
  const brief = await briefRef.get();
  if (removed.includes(brief.get('autoStartedFor') as string)) await picksCol(ws).doc(issueId).delete();
  const runId = brief.get('activeRunId') as string | undefined;
  if (!runId) return;
  const ref = runsCol(ws).doc(runId);
  await db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as AgentRun | undefined;
    if (!run || run.status !== 'queued' || run.via !== 'automation' || !removed.includes(run.runAsUserId)) return;
    const t = now();
    tx.update(ref, { status: 'canceled', cancelRequestedAt: t, finishedAt: t, updatedAt: t });
    tx.update(briefRef, { activeRunId: null, autoStartedFor: null, lastRunId: null });
  });
}

/** The person's permissions, as they are now: an automatic start can do nothing they couldn't. */
async function memberContext(ws: string, uid: string, issue: Assigned): Promise<WorkspaceContext | null> {
  const ctx = await loadWorkspaceContext({ uid, email: null, via: 'automation' }, ws).catch(() => null);
  if (!ctx?.permissions.has('agents.run') || !canSeeTeam(ctx, issue.teamId, issue.teamPrivate !== false)) return null;
  return ctx;
}

async function workspaceRepos(ws: string): Promise<AgentRepo[]> {
  return (await reposCol(ws).limit(50).get()).docs.map((d) => ({ ...(d.data() as AgentRepo), id: d.id }));
}

async function consider(ws: string, issue: Assigned, uid: string, pref: AgentPref) {
  if (!(await memberContext(ws, uid, issue))) return;
  const briefRef = briefsCol(ws).doc(issue.id);
  const brief = await briefRef.get();
  if (brief.get('lastRunId') || brief.get('activeRunId') || brief.get('autoStartedFor')) return;
  const meta = { issueId: issue.id, teamId: issue.teamId, teamPrivate: issue.teamPrivate !== false, updatedAt: now(), updatedBy: uid };
  const repos = await workspaceRepos(ws);
  let pick: { repoId: string };
  {
    const labelIds = (issue.labelIds ?? []).slice(0, 30).filter((id) => idSchema.safeParse(id).success);
    const labels = labelIds.length ? await db.getAll(...labelIds.map((id) => db.doc(`workspaces/${ws}/labels/${id}`))) : [];
    const result = pickRepository({ teamId: issue.teamId, title: issue.title, description: issue.description, labels: labels.map((l) => String(l.get('name') ?? '')) }, repos);
    if (result.repoId === null) {
      if (!result.candidates.length) {
        await tell(ws, uid, issue, `Connect a repository so an agent can work on ${issue.identifier}`);
        return;
      }
      await briefRef.set({ ...meta, autoStartedFor: uid }, { merge: true });
      if (!(await askDevice(ws, issue, uid, pref, repos.filter((r) => result.candidates.includes(r.id))))) {
        await tell(ws, uid, issue, `Choose this project’s code in its settings, then start the agent on ${issue.identifier}`);
      }
      return;
    }
    pick = result;
  }
  await proceed(ws, issue, uid, pref, pick);
}

/** Queues the question for one of the person's own online PCs. False when none can answer it. */
async function askDevice(ws: string, issue: Assigned, uid: string, pref: AgentPref, repos: AgentRepo[]) {
  const devices = (await devicesCol(ws).where('createdBy', '==', uid).limit(10).get()).docs;
  const t = now();
  const order = userAgentPriority(pref);
  let chosen: { id: string; agent: AgentKind } | null = null;
  for (const d of devices) {
    const data = d.data() as Device;
    if (data.adapter !== 'command' || data.paused || !deviceOnline({ lastSeenAt: data.lastSeenAt ?? null }, t)) continue;
    const agent = pickAgentByPriority(order, { available: data.agents ?? [] });
    if (agent) { chosen = { id: d.id, agent }; break; }
  }
  if (!chosen) return false;
  await picksCol(ws).doc(issue.id).set({
    issueId: issue.id, deviceId: chosen.id, userId: uid, agent: chosen.agent, repoIds: repos.map((r) => r.id),
    prompt: repositoryPickPrompt(issue, repos), createdAt: t,
  });
  return true;
}

export async function pickRequests(ws: string, deviceId: string) {
  const snap = await picksCol(ws).where('deviceId', '==', deviceId).limit(3).get();
  return snap.docs.map((d) => ({ issueId: d.id, agent: d.get('agent') as AgentKind, prompt: d.get('prompt') as string }));
}

/** The device's agent chose a repository, or couldn't. */
export async function answerPick(device: DeviceActor, issueId: string, answer: string) {
  const ws = device.workspaceId;
  const ref = picksCol(ws).doc(issueId);
  const pick = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || s.get('deviceId') !== device.deviceId) return null;
    tx.delete(ref);
    return s.data() as { userId: string; repoIds: string[] };
  });
  if (!pick) return { ok: true as const };
  const issue = { ...((await issueDoc(ws, issueId).get()).data() as Assigned), id: issueId };
  const pref = (await prefsRef(ws, pick.userId).get()).data() as AgentPref | undefined;
  if (!issue.identifier || !open(issue) || !issue.assigneeIds.includes(pick.userId) || !pref || pref.mode === 'off') return { ok: true as const };
  const chosen = parseRepositoryPick(answer, pick.repoIds);
  // Someone may have started it by hand while the question was waiting.
  if ((await briefsCol(ws).doc(issueId).get()).get('lastRunId')) return { ok: true as const };
  if (!chosen) await tell(ws, pick.userId, issue, `Choose this project’s code in its settings, then start the agent on ${issue.identifier}`);
  else await proceed(ws, issue, pick.userId, pref, chosen);
  return { ok: true as const };
}

/** Starts the run in the chosen repository, or asks first. */
async function proceed(ws: string, issue: Assigned, uid: string, pref: AgentPref, pick: { repoId: string }) {
  const ctx = await memberContext(ws, uid, issue);
  if (!ctx) return;
  await briefsCol(ws).doc(issue.id).set({
    issueId: issue.id, teamId: issue.teamId, teamPrivate: issue.teamPrivate !== false,
    autoStartedFor: uid, updatedAt: now(), updatedBy: uid,
  }, { merge: true });

  const waiting = await runsCol(ws).where('runAsUserId', '==', uid).where('status', '==', 'queued').limit(MAX_AUTO_QUEUED).get();
  if (pref.mode === 'ask' || waiting.size >= MAX_AUTO_QUEUED) {
    await tell(ws, uid, issue, `${issue.identifier} is ready for your agent. Press Start Brainiac to begin`);
    return;
  }
  try {
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(issueDoc(ws, issue.id))).data() as Assigned | undefined;
      if (!current || !open(current) || !current.assigneeIds.includes(uid)) return;
      const plan = await prepareDispatch(tx, ctx, { ...current, id: issue.id }, { via: 'automation', requestedBy: uid, runAsUserId: uid, repoId: pick.repoId });
      plan.write();
    });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await tell(ws, uid, issue, `The agent could not start on ${issue.identifier}: ${e.message}`.slice(0, 250));
  }
}
