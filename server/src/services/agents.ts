/**
 * Agent runs (docs/AGENT_RUNS.md): devices, repositories, dispatch and the runner protocol.
 *
 * Collections (all under workspaces/{ws}):
 *   devices/{deviceId}           — registered machines (members read; server writes)
 *   deviceSecrets/{deviceId}     — sha256 of the device token (server only)
 *   agentRepos/{repoId}          — repositories agents work on (members read; server writes)
 *   agentBriefs/{issueId}        — which run is working on an issue (the name is older than the content) (team-visible read; server writes)
 *   agentRuns/{runId}            — one attempt (team-visible read; server writes)
 *     events/{eventId}           — timeline
 *     prompt/current             — the rendered prompt the device received
 *
 * Users act through the `agents` callable, REST and MCP with the usual authz. Devices authenticate with
 * their own `brd_` token and can only see and update runs assigned to them.
 */
import type { DocumentData } from '@brainiac/localdb/admin';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FieldValue, type DocumentReference, type Transaction } from '@brainiac/localdb/admin';
import {
  docTitleFromFile,
  AGENT_KINDS, agentActionSchema, agentBranchName, blockedStatus, buildSearchTokens, atLeast, canTransitionRun,
  DEVICE_TOKEN_PREFIX, isActiveRunStatus, isRole, MAX_AGENT_REPOS, MAX_DEVICES, MAX_RUN_ATTEMPTS, memberCanSeeTeam,
  previewUrlFor, prNumberFromUrl, rankDevices, projectRepo, renderAgentPrompt, RUN_CLAIM_LEASE_MS, runnerHeartbeatSchema,
  runnerReportSchema, statusTransitionPatch, STATUS_CATEGORIES, MAX_USER_PARALLEL, userAgentPriority, userParallelLimit,
  type AgentKind, type AgentPref, type AgentRepo, type AgentRun, type AgentRunEvent, type AgentRunStatus,
  type ClaimedRun, type Device, type FollowUpKind, type Issue,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { assertCanSeeTeam, authorize, canSeeTeam, loadWorkspaceContext, require as requirePermission, type Actor, type ServerMember, type WorkspaceContext, isWorkspacePaused } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { isOthers } from '../platform/auth.js';
import { publicHookBase } from '../platform/public-url.js';
import { bucket } from '../platform/storage.js';
import { listRepoBranches, setProjectCode, startTask } from './task-start.js';
import { pickRequests, setAgentPriority, setAutoStart, setWorkers } from './auto-start.js';
import { sendMessage } from './run-chat.js';
import { compareBranch, followUpRun, listBranches, mergePr, raisePr, refreshPr } from './pull-requests.js';

export const AGENT_ACTOR_ID = 'brainiac-agent';
export const AGENT_ACTOR_NAME = 'Brainiac';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const wsPath = (ws: string) => `workspaces/${ws}`;
export const devicesCol = (ws: string) => db.collection(`${wsPath(ws)}/devices`);
const secretsCol = (ws: string) => db.collection(`${wsPath(ws)}/deviceSecrets`);
export const reposCol = (ws: string) => db.collection(`${wsPath(ws)}/agentRepos`);
export const briefsCol = (ws: string) => db.collection(`${wsPath(ws)}/agentBriefs`);
export const runsCol = (ws: string) => db.collection(`${wsPath(ws)}/agentRuns`);
const issueRef = (ws: string, id: string) => db.doc(`${wsPath(ws)}/issues/${id}`);
const promptRef = (run: DocumentReference) => run.collection('prompt').doc('current');

type StoredIssue = Issue & { teamPrivate?: boolean };

function deviceFrom(id: string, d: DocumentData | undefined): Device | null {
  if (!d) return null;
  return {
    id, name: String(d.name ?? ''), adapter: d.adapter === 'command' ? 'command' : 'paradev',
    maxConcurrent: Number(d.maxConcurrent ?? 1), allowedUserIds: d.allowedUserIds ?? [], repos: d.repos ?? {},
    paused: d.paused === true, createdBy: d.createdBy, createdAt: d.createdAt, updatedAt: d.updatedAt,
    tokenPrefix: d.tokenPrefix ?? '', lastSeenAt: d.lastSeenAt ?? null, runnerVersion: d.runnerVersion ?? null,
    personal: d.personal === true, hostname: d.hostname ?? null, platform: d.platform ?? null, agents: d.agents ?? [], localProjects: d.localProjects ?? [],
    accounts: d.accounts ?? [], selectedAccounts: d.selectedAccounts ?? {},
    runAsEmails: d.runAsEmails ?? [], allowAnyUser: d.allowAnyUser === true, activeRunIds: d.activeRunIds ?? [],
  };
}

function requireWeb(actor: Actor, what: string) {
  if (actor.token) throw new AppError('permission-denied', `${what} needs a signed-in Brainiac session`);
}

// ---------------------------------------------------------------- devices

/**
 * Admins manage every device. A member may connect, re-key and remove their own PC: a `personal` command
 * device that only ever runs that member's tasks.
 */
async function deviceAccess(actor: Actor, ws: string, device: { createdBy?: string; personal?: boolean } | null) {
  const ctx = await loadWorkspaceContext(actor, ws);
  const own = !!device && device.createdBy === actor.uid && device.personal === true;
  requirePermission(ctx, !ctx.permissions.has('agents.manage') && own ? 'agents.run' : 'agents.manage');
  return ctx;
}

function newDeviceToken(ws: string, deviceId: string) {
  const secret = randomBytes(32).toString('base64url');
  return { token: `${DEVICE_TOKEN_PREFIX}${ws}.${deviceId}.${secret}`, hash: sha256(secret), prefix: `${DEVICE_TOKEN_PREFIX}${deviceId.slice(0, 6)}` };
}

async function createDevice(actor: Actor, ws: string, input: { name: string; adapter: Device['adapter']; maxConcurrent: number }) {
  requireWeb(actor, 'Registering a device');
  const ctx = await deviceAccess(actor, ws, input.adapter === 'command' ? { createdBy: actor.uid, personal: true } : null);
  const personal = !ctx.permissions.has('agents.manage');
  const ref = devicesCol(ws).doc();
  const { token, hash, prefix } = newDeviceToken(ws, ref.id);
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(devicesCol(ws).limit(MAX_DEVICES));
    if (existing.size >= MAX_DEVICES) throw new AppError('resource-exhausted', `A workspace can register up to ${MAX_DEVICES} devices`);
    const t = now();
    tx.create(ref, {
      id: ref.id, ...input, personal, allowedUserIds: [], repos: {}, paused: false, createdBy: actor.uid, createdAt: t, updatedAt: t,
      tokenPrefix: prefix, lastSeenAt: null, runnerVersion: null, hostname: null, platform: null, agents: [],
      localProjects: [], accounts: [], selectedAccounts: {}, runAsEmails: [], allowAnyUser: false, activeRunIds: [],
    });
    tx.create(secretsCol(ws).doc(ref.id), { hash, createdAt: t });
  });
  await audit(ws, actor, 'device.created', 'device', ref.id, { adapter: input.adapter });
  return { deviceId: ref.id, token }; // shown once
}

async function updateDevice(actor: Actor, ws: string, deviceId: string, patch: Record<string, unknown> & { repos?: Record<string, unknown>; allowedUserIds?: string[] }) {
  await authorize(actor, ws, 'agents.manage');
  const ref = devicesCol(ws).doc(deviceId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AppError('not-found', 'Device not found');
    if (patch.repos) {
      const repoIds = Object.keys(patch.repos);
      const repos = repoIds.length ? await tx.getAll(...repoIds.map((id) => reposCol(ws).doc(id))) : [];
      if (repos.some((r) => !r.exists)) throw new AppError('invalid-argument', 'Unknown repository');
    }
    if (patch.allowedUserIds?.length) {
      const members = await tx.getAll(...patch.allowedUserIds.map((id) => db.doc(`${wsPath(ws)}/members/${id}`)));
      if (members.some((m) => !m.exists || m.get('deactivated'))) throw new AppError('invalid-argument', 'Unknown member');
    }
    tx.update(ref, { ...patch, updatedAt: now() });
  });
  await audit(ws, actor, 'device.updated', 'device', deviceId, { fields: Object.keys(patch) });
  return { ok: true as const };
}

async function rotateDeviceToken(actor: Actor, ws: string, deviceId: string) {
  requireWeb(actor, 'Rotating a device token');
  const ref = devicesCol(ws).doc(deviceId);
  await deviceAccess(actor, ws, (await ref.get()).data() ?? null);
  const { token, hash, prefix } = newDeviceToken(ws, deviceId);
  await db.runTransaction(async (tx) => {
    if (!(await tx.get(ref)).exists) throw new AppError('not-found', 'Device not found');
    tx.update(ref, { tokenPrefix: prefix, updatedAt: now() });
    tx.set(secretsCol(ws).doc(deviceId), { hash, createdAt: now() });
  });
  await audit(ws, actor, 'device.token_rotated', 'device', deviceId);
  return { deviceId, token };
}

async function deleteDevice(actor: Actor, ws: string, deviceId: string) {
  const ref = devicesCol(ws).doc(deviceId);
  const device = deviceFrom(deviceId, (await ref.get()).data());
  await deviceAccess(actor, ws, device);
  if (!device) throw new AppError('not-found', 'Device not found');
  const working = await runsCol(ws).where('deviceId', '==', deviceId).where('status', 'in', ['starting', 'running']).limit(1).get();
  if (!working.empty) throw new AppError('failed-precondition', 'The device is working on a run. Cancel it first.');
  // Queued runs that could only go to this device fail; others drop it from their candidates.
  const queued = await runsCol(ws).where('candidateDeviceIds', 'array-contains', deviceId).where('status', '==', 'queued').limit(200).get();
  const t = now();
  for (const run of queued.docs) {
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(run.ref)).data() as AgentRun | undefined;
      if (!current || current.status !== 'queued') return;
      const left = current.candidateDeviceIds.filter((id) => id !== deviceId);
      if (left.length) tx.update(run.ref, { candidateDeviceIds: left, updatedAt: t });
      else await finishRunTx(tx, ws, run.ref, current, { status: 'failed', error: 'The device was removed before it started this run' }, t, null);
    });
  }
  const batch = db.batch();
  batch.delete(ref);
  batch.delete(secretsCol(ws).doc(deviceId));
  await batch.commit();
  await audit(ws, actor, 'device.deleted', 'device', deviceId);
  return { ok: true as const };
}

/** Picks which signed-in account automations use for an agent (null disconnects it). */
async function selectAiAccount(actor: Actor, ws: string, agent: AgentKind, selection: { deviceId: string; accountId: string } | null) {
  requireWeb(actor, 'Choosing an AI account');
  await authorize(actor, ws, 'agents.manage');
  await db.runTransaction(async (tx) => {
    const devices = (await tx.get(devicesCol(ws).limit(MAX_DEVICES))).docs;
    if (selection) {
      const target = devices.find((d) => d.id === selection.deviceId);
      const account = deviceFrom(selection.deviceId, target?.data())?.accounts.find((a) => a.id === selection.accountId && a.agent === agent);
      if (!account) throw new AppError('not-found', 'That account is no longer signed in on the device');
    }
    for (const d of devices) {
      if (d.id === selection?.deviceId) tx.update(d.ref, { [`selectedAccounts.${agent}`]: selection.accountId, updatedAt: now() });
      else if (d.get(`selectedAccounts.${agent}`) !== undefined) tx.update(d.ref, { [`selectedAccounts.${agent}`]: FieldValue.delete(), updatedAt: now() });
    }
  });
  await audit(ws, actor, selection ? 'ai_account.selected' : 'ai_account.disconnected', 'device', selection?.deviceId ?? ws, { agent });
  return { ok: true as const };
}

// ---------------------------------------------------------------- repositories

async function createRepo(actor: Actor, ws: string, repo: Omit<AgentRepo, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>) {
  await authorize(actor, ws, 'agents.manage');
  const ref = reposCol(ws).doc();
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(reposCol(ws).limit(MAX_AGENT_REPOS));
    if (existing.size >= MAX_AGENT_REPOS) throw new AppError('resource-exhausted', `A workspace can have up to ${MAX_AGENT_REPOS} repositories`);
    const t = now();
    tx.create(ref, { id: ref.id, ...repo, createdBy: actor.uid, createdAt: t, updatedAt: t });
  });
  await audit(ws, actor, 'agent_repo.created', 'agentRepo', ref.id);
  return { repoId: ref.id };
}

async function updateRepo(actor: Actor, ws: string, repoId: string, patch: Record<string, unknown>) {
  await authorize(actor, ws, 'agents.manage');
  const ref = reposCol(ws).doc(repoId);
  await db.runTransaction(async (tx) => {
    if (!(await tx.get(ref)).exists) throw new AppError('not-found', 'Repository not found');
    tx.update(ref, { ...patch, updatedAt: now() });
  });
  await audit(ws, actor, 'agent_repo.updated', 'agentRepo', repoId, { fields: Object.keys(patch) });
  return { ok: true as const };
}

async function deleteRepo(actor: Actor, ws: string, repoId: string) {
  await authorize(actor, ws, 'agents.manage');
  const ref = reposCol(ws).doc(repoId);
  if (!(await ref.get()).exists) throw new AppError('not-found', 'Repository not found');
  const devices = await devicesCol(ws).limit(MAX_DEVICES).get();
  const batch = db.batch();
  for (const d of devices.docs) if (d.get(`repos.${repoId}`) !== undefined) batch.update(d.ref, { [`repos.${repoId}`]: FieldValue.delete() });
  batch.delete(ref);
  await batch.commit();
  await audit(ws, actor, 'agent_repo.deleted', 'agentRepo', repoId);
  return { ok: true as const };
}

// ---------------------------------------------------------------- briefs

async function visibleIssueFor(ctx: WorkspaceContext, issueId: string, tx?: Transaction) {
  const ref = issueRef(ctx.workspaceId, issueId);
  const snap = await (tx ? tx.get(ref) : ref.get());
  const issue = snap.data() as StoredIssue | undefined;
  if (!issue || issue.draft || issue.deletedAt != null) throw new AppError('not-found', 'Issue not found');
  assertCanSeeTeam(ctx, issue.teamId, issue.teamPrivate !== false);
  return { ref, issue: { ...issue, id: snap.id } };
}

// ---------------------------------------------------------------- dispatch

export interface DispatchOptions {
  deviceId?: string | null;
  via: AgentRun['via'];
  requestedBy: string;
  /** Automations: a project with no code set up is not agent work, so skip quietly instead of failing. */
  skipWithoutRepo?: boolean;
  /** Defaults: the earlier run's (a follow-up), else the project's repository, its agent and the assignee. */
  repoId?: string;
  agent?: AgentKind | undefined;
  runAsUserId?: string;
  /** A second pass over an earlier run's branch: same repository, developer and pull request. */
  followUp?: { kind: FollowUpKind; previous: AgentRun; baseBranch: string };
  /** Brainiac raises the pull request itself when the agent finishes. On unless set to false; Raise PR stays as the retry. */
  autoPr?: boolean;
  fromStatusId?: string | null;
}

/**
 * Validates and stages a new run inside a transaction (reads only). Call the returned `write` after all
 * other reads of the transaction. Used by the callable, REST/MCP and the automation action.
 */
export async function prepareDispatch(tx: Transaction, ctx: WorkspaceContext, issue: StoredIssue & { id: string }, opts: DispatchOptions & { skipWithoutRepo: true }): Promise<Dispatch | null>;
export async function prepareDispatch(tx: Transaction, ctx: WorkspaceContext, issue: StoredIssue & { id: string }, opts: DispatchOptions): Promise<Dispatch>;
export async function prepareDispatch(tx: Transaction, ctx: WorkspaceContext, issue: StoredIssue & { id: string }, opts: DispatchOptions): Promise<Dispatch | null> {
  const ws = ctx.workspaceId;
  if (!ctx.permissions.has('agents.run')) throw new AppError('permission-denied', 'Missing permission: agents.run');
  if (issue.archivedAt != null || issue.deletedAt != null || issue.draft) throw new AppError('failed-precondition', 'Archived, deleted and draft issues cannot be sent to an agent');
  const teamPrivate = issue.teamPrivate !== false;
  const briefRef = briefsCol(ws).doc(issue.id);
  const briefSnap = await tx.get(briefRef);
  const activeRunId = briefSnap.get?.('activeRunId') as string | null | undefined;
  if (activeRunId) {
    const active = (await tx.get(runsCol(ws).doc(activeRunId))).data() as AgentRun | undefined;
    if (active && isActiveRunStatus(active.status)) throw new AppError('already-exists', 'An agent is already working on this issue');
  }
  const previous = opts.followUp?.previous;
  const repoId = previous?.repoId ?? opts.repoId
    ?? projectRepo((await tx.get(reposCol(ws).limit(MAX_AGENT_REPOS))).docs.map((d) => ({ ...(d.data() as AgentRepo), id: d.id })), issue.teamId)?.id;
  const repo = repoId ? (await tx.get(reposCol(ws).doc(repoId))).data() as AgentRepo | undefined : undefined;
  if (!repoId || !repo) {
    if (opts.skipWithoutRepo) return null;
    throw new AppError('failed-precondition', 'Choose this project’s code first');
  }
  const runAsUserId = previous?.runAsUserId ?? opts.runAsUserId ?? issue.assigneeIds?.[0] ?? opts.requestedBy;
  const [runAsSnap, requesterSnap, runAsPrefSnap] = await tx.getAll(
    db.doc(`${wsPath(ws)}/members/${runAsUserId}`),
    db.doc(`${wsPath(ws)}/members/${opts.requestedBy}`),
    db.doc(`${wsPath(ws)}/agentPrefs/${runAsUserId}`),
  );
  const runAs = runAsSnap!.data() as ServerMember | undefined;
  if (!runAs || !isRole(runAs.role) || !memberCanSeeTeam(runAs, issue.teamId, teamPrivate)) {
    throw new AppError('failed-precondition', 'The developer this run is for is not an active member who can see the issue');
  }
  const runAsPref = runAsPrefSnap!.data() as AgentPref | undefined;
  const runAsAiAgent = (AGENT_KINDS as readonly string[]).includes(String(runAs.aiAgent ?? '')) ? (runAs.aiAgent as AgentKind) : null;
  const requesterName = (requesterSnap!.get('displayName') as string | undefined) || (opts.via === 'automation' ? 'an automation' : 'a teammate');

  const deviceSnaps = await tx.get(devicesCol(ws).limit(MAX_DEVICES));
  const devices = deviceSnaps.docs.map((d) => deviceFrom(d.id, d.data())!).filter(Boolean);
  const pinned = opts.deviceId ?? null;
  if (pinned && !devices.some((d) => d.id === pinned)) throw new AppError('failed-precondition', 'That device is not registered');
  const t = now();
  const explicitAgent = opts.agent ?? previous?.agent ?? null;
  const hasUserPref = Boolean(runAsPref?.priority?.length || runAsAiAgent || (runAsPref && runAsPref.mode !== 'off' && runAsPref.agent));
  const preferredOrder = explicitAgent
    ? [explicitAgent]
    : hasUserPref
      ? userAgentPriority(runAsPref, runAsAiAgent)
      : [repo.agent ?? 'claude'];
  let agent: AgentKind = preferredOrder[0]!;
  let candidates: Device[] = [];
  let rejected: { device: Device; reason: string }[] = [];
  for (const candidateAgent of preferredOrder) {
    const ranked = rankDevices(devices, {
      repoId, runAsUserId, runAsEmail: runAs.email ?? null, agent: candidateAgent, deviceId: pinned,
    }, t);
    if (ranked.candidates.length) {
      agent = candidateAgent;
      candidates = ranked.candidates;
      rejected = ranked.rejected;
      break;
    }
    if (!rejected.length) rejected = ranked.rejected;
  }
  if (!candidates.length) {
    const why = rejected.map((r) => `${r.device.name}: ${r.reason}`).join('; ');
    throw new AppError('failed-precondition', devices.length ? `No device can take this run (${why})` : 'Connect your PC first: Profile → Integrations → AI integration');
  }

  const runRef = runsCol(ws).doc();
  const branch = previous?.branch ?? agentBranchName(repo.branchPrefix, issue.identifier, issue.title);
  const baseBranch = opts.followUp?.baseBranch ?? repo.defaultBranch;
  const followUp = opts.followUp?.kind ?? null;
  const base = publicHookBase();
  const prompt = renderAgentPrompt({
    issue, repo, run: { id: runRef.id, branch, baseBranch, followUp },
    issueUrl: base ? `${base}/${ws}/issue/${issue.identifier}` : null, requestedBy: requesterName,
  });
  const run: AgentRun = {
    id: runRef.id, issueId: issue.id, identifier: issue.identifier, issueTitle: issue.title, teamId: issue.teamId, teamPrivate,
    repoId, repoName: repo.name, followUp, pr: previous?.pr ?? null, candidateDeviceIds: candidates.map((d) => d.id), deviceId: null, deviceName: null,
    requestedBy: opts.requestedBy, runAsUserId, runAsEmail: runAs.email ?? null, agent, model: previous?.model ?? null, effort: previous?.effort ?? null,
    branch, baseBranch, status: 'queued', attempt: 1, prUrl: previous?.prUrl ?? null, previewUrl: null, summary: null, error: null,
    externalId: null, externalUrl: null, via: opts.via, createdAt: t, updatedAt: t, claimedAt: null, startedAt: null,
    finishedAt: null, leaseExpiresAt: null, cancelRequestedAt: null, autoPr: opts.autoPr ?? previous?.autoPr ?? true,
    fromStatusId: opts.fromStatusId ?? null,
  };
  const target = pinned ? candidates[0]!.name : candidates.length === 1 ? candidates[0]!.name : `the first free of ${candidates.length} devices`;
  return {
    run,
    write() {
      tx.create(runRef, run);
      tx.create(promptRef(runRef), { prompt, createdAt: t });
      tx.set(briefRef, { issueId: issue.id, teamId: issue.teamId, teamPrivate, updatedAt: t, updatedBy: opts.requestedBy, activeRunId: runRef.id, lastRunId: runRef.id }, { merge: true });
      addEvent(tx, runRef, { kind: 'status', status: 'queued', message: `Queued for ${target}` }, t);
      agentComment(tx, ws, issue.id, `Agent run queued for **${target}** on \`${branch}\` (requested by ${requesterName}).`, t);
    },
  };
}

interface Dispatch { run: AgentRun; write(): void }

export async function startRun(actor: Actor, ws: string, issueId: string, deviceId: string | null | undefined, via: AgentRun['via'], agent?: AgentKind) {
  const ctx = await authorize(actor, ws, 'agents.run');
  const run = await db.runTransaction(async (tx) => {
    const { issue } = await visibleIssueFor(ctx, issueId, tx);
    const plan = await prepareDispatch(tx, ctx, issue, { deviceId: deviceId ?? null, via, requestedBy: actor.uid, agent });
    plan.write();
    return plan.run;
  });
  await audit(ws, actor, 'agent_run.started', 'agentRun', run.id, { issueId: run.issueId, candidates: run.candidateDeviceIds.length });
  return publicRun(run);
}

async function cancelRun(actor: Actor, ws: string, runId: string) {
  const ctx = await authorize(actor, ws, 'agents.run');
  const ref = runsCol(ws).doc(runId);
  await db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as AgentRun | undefined;
    if (!run) throw new AppError('not-found', 'Run not found');
    assertCanSeeTeam(ctx, run.teamId, run.teamPrivate);
    if (run.status === 'canceled' || run.status === 'failed') return;
    const t = now();
    // The task goes back to where it was, unless someone has moved it on since.
    const taskRef = issueRef(ws, run.issueId);
    const issue = (await tx.get(taskRef)).data() as Issue | undefined;
    const from = run.fromStatusId ? (await tx.get(db.doc(`${wsPath(ws)}/statuses/${run.fromStatusId}`))).data() : undefined;
    const category = STATUS_CATEGORIES.find((c) => c === from?.category);
    await finishRunTx(tx, ws, ref, run, { status: 'canceled', cancelRequestedAt: t }, t, `Agent run canceled.`);
    if ((issue?.statusCategory === 'started' || issue?.statusCategory === 'blocked') && category && from?.teamId === issue.teamId) {
      tx.update(taskRef, { statusId: run.fromStatusId!, ...statusTransitionPatch(issue, category, t), updatedAt: t, lastActorId: actor.uid, lastVia: 'web' });
    }
  });
  await audit(ws, actor, 'agent_run.canceled', 'agentRun', runId);
  return { ok: true as const };
}

export function publicRun(run: AgentRun) {
  const { leaseExpiresAt: _lease, ...rest } = run;
  return rest;
}

export async function listRuns(actor: Actor, ws: string, input: { issueId?: string; limit: number }) {
  const ctx = await authorize(actor, ws, 'issues.read');
  let q = runsCol(ws).orderBy('createdAt', 'desc');
  if (input.issueId) {
    const { issue } = await visibleIssueFor(ctx, input.issueId);
    q = runsCol(ws).where('issueId', '==', issue.id).orderBy('createdAt', 'desc');
  }
  const snap = await q.limit(Math.min(input.limit * 3, 300)).get();
  const runs = snap.docs.map((d) => d.data() as AgentRun).filter((r) => canSeeTeam(ctx, r.teamId, r.teamPrivate));
  if (atLeast(ctx.role, 'admin')) return runs.slice(0, input.limit).map(publicRun);
  // Everyone else sees the work of tasks they are on (a task can have several people).
  const uid = ctx.actor.uid;
  const unsure = runs.filter((r) => r.runAsUserId !== uid && r.requestedBy !== uid);
  const ids = [...new Set(unsure.map((r) => r.issueId))].slice(0, 100);
  const assigned = new Set<string>();
  if (ids.length) {
    const docs = await db.getAll(...ids.map((id) => issueRef(ws, id)));
    for (const d of docs) if (((d.get('assigneeIds') as string[] | undefined) ?? []).includes(uid)) assigned.add(d.id);
  }
  return runs.filter((r) => r.runAsUserId === uid || r.requestedBy === uid || assigned.has(r.issueId))
    .slice(0, input.limit).map(publicRun);
}

/** Devices and repositories, for agents choosing where work goes (no machine details). */
export async function listAgentTargets(actor: Actor, ws: string) {
  await authorize(actor, ws, 'issues.read');
  const [devices, repos] = await Promise.all([devicesCol(ws).limit(MAX_DEVICES).get(), reposCol(ws).limit(MAX_AGENT_REPOS).get()]);
  const t = now();
  return {
    repositories: repos.docs.map((r) => ({ id: r.id, name: r.get('name'), repoUrl: r.get('repoUrl'), defaultBranch: r.get('defaultBranch'), teamIds: r.get('teamIds') ?? [] })),
    devices: devices.docs.map((d) => deviceFrom(d.id, d.data())!).map((d) => ({
      id: d.id, name: d.name, adapter: d.adapter, online: d.lastSeenAt != null && t - d.lastSeenAt <= 90_000, paused: d.paused,
      repositoryIds: Object.keys(d.repos), busy: d.activeRunIds.length >= d.maxConcurrent,
    })),
  };
}

// ---------------------------------------------------------------- shared write helpers

export function addEvent(tx: Transaction, runRef: DocumentReference, e: Omit<AgentRunEvent, 'id' | 'at'>, at: number) {
  const ref = runRef.collection('events').doc();
  tx.create(ref, { id: ref.id, at, ...e });
}

export function agentComment(tx: Transaction, ws: string, issueId: string, body: string, at: number) {
  const ref = issueRef(ws, issueId).collection('comments').doc();
  tx.create(ref, {
    id: ref.id, issueId, authorId: AGENT_ACTOR_ID, authorName: AGENT_ACTOR_NAME, via: 'agent', body, mentions: [], reactions: {},
    createdAt: at, updatedAt: at, editedAt: null, deletedAt: null,
  });
}

export function notify(tx: Transaction, ws: string, uids: Iterable<string>, run: Pick<AgentRun, 'issueId' | 'identifier'>, title: string, at: number) {
  for (const uid of new Set(uids)) {
    if (!uid || uid === AGENT_ACTOR_ID) continue;
    const ref = db.collection(`users/${uid}/notifications`).doc();
    tx.create(ref, {
      id: ref.id, workspaceId: ws, kind: 'agent_run', issueId: run.issueId, issueIdentifier: run.identifier, title,
      actorId: AGENT_ACTOR_ID, createdAt: at, readAt: null, archivedAt: null,
    });
  }
}

export async function findBacklogStatus(tx: Transaction, ws: string, teamId: string) {
  const statuses = await tx.get(db.collection(`${wsPath(ws)}/statuses`).where('teamId', '==', teamId).limit(100));
  return statuses.docs.filter((s) => s.get('category') === 'backlog')
    .sort((a, b) => (a.get('position') as number) - (b.get('position') as number))[0]?.id;
}

/** The team's Blocked status, added to teams that don't have one yet. Writes then: call after the other reads. */
export async function findBlockedStatus(tx: Transaction, ws: string, teamId: string) {
  const statuses = await tx.get(db.collection(`${wsPath(ws)}/statuses`).where('teamId', '==', teamId).limit(100));
  const found = statuses.docs.filter((s) => s.get('category') === 'blocked')
    .sort((a, b) => (a.get('position') as number) - (b.get('position') as number))[0]?.id;
  if (found) return found;
  const id = `blocked-${teamId}`;
  tx.set(db.doc(`${wsPath(ws)}/statuses/${id}`), blockedStatus(id, teamId));
  return id;
}

/** Ends a run (failed/canceled) and frees the issue for a new one. Reads first: call before other writes. */
async function finishRunTx(tx: Transaction, ws: string, ref: DocumentReference, run: AgentRun, patch: Partial<AgentRun> & { status: 'failed' | 'canceled' }, at: number, comment: string | null) {
  const briefRef = briefsCol(ws).doc(run.issueId);
  const brief = await tx.get(briefRef);
  // A task the agent could not do completely is Blocked, also when an earlier pass left a pull request open.
  const taskRef = issueRef(ws, run.issueId);
  let task: Issue | undefined;
  let blocked: string | undefined;
  if (patch.status === 'failed') {
    task = (await tx.get(taskRef)).data() as Issue | undefined;
    if (task && ['backlog', 'unstarted', 'started'].includes(task.statusCategory)) {
      blocked = await findBlockedStatus(tx, ws, task.teamId);
    }
  }
  if (task && blocked) tx.update(taskRef, { statusId: blocked, ...statusTransitionPatch(task, 'blocked', at), updatedAt: at, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
  tx.update(ref, { ...patch, waiting: false, pendingInput: false, updatedAt: at, finishedAt: at, leaseExpiresAt: null });
  if (brief.get('activeRunId') === run.id) tx.update(briefRef, { activeRunId: null });
  addEvent(tx, ref, { kind: patch.status === 'failed' ? 'error' : 'status', status: patch.status, message: patch.error ?? (patch.status === 'canceled' ? 'Canceled' : 'Failed') }, at);
  if (comment) agentComment(tx, ws, run.issueId, comment, at);
  else if (patch.status === 'failed') agentComment(tx, ws, run.issueId, `Agent run failed: ${patch.error ?? 'unknown error'}`, at);
  if (patch.status === 'failed') notify(tx, ws, [run.requestedBy, run.runAsUserId], run, `Agent run failed on ${run.identifier}`, at);
}

// ---------------------------------------------------------------- callable

export async function agentAction(actor: Actor, raw: unknown) {
  const input = parse(agentActionSchema, raw);
  const ws = input.workspaceId;
  switch (input.action) {
    case 'createDevice': return createDevice(actor, ws, input.device);
    case 'updateDevice': return updateDevice(actor, ws, input.deviceId, input.patch);
    case 'rotateDeviceToken': return rotateDeviceToken(actor, ws, input.deviceId);
    case 'deleteDevice': return deleteDevice(actor, ws, input.deviceId);
    case 'createRepo': return createRepo(actor, ws, input.repo);
    case 'updateRepo': return updateRepo(actor, ws, input.repoId, input.patch);
    case 'selectAiAccount': return selectAiAccount(actor, ws, input.agent, input.selection);
    case 'deleteRepo': return deleteRepo(actor, ws, input.repoId);
    case 'startRun': return startRun(actor, ws, input.issueId, input.deviceId, 'web', input.agent);
    case 'cancelRun': return cancelRun(actor, ws, input.runId);
    case 'listBranches': return listBranches(actor, ws, input.runId);
    case 'compareBranch': return compareBranch(actor, ws, input.runId, input.base);
    case 'raisePr': return raisePr(actor, ws, input);
    case 'refreshPr': return refreshPr(actor, ws, input.runId);
    case 'mergePr': return mergePr(actor, ws, input);
    case 'followUpRun': return followUpRun(actor, ws, input);
    case 'sendMessage': return sendMessage(actor, ws, input.runId, input.text, input.attachmentIds, {
      ...(input.model ? { model: input.model } : {}), ...(input.effort ? { effort: input.effort } : {}), ...(input.plan ? { plan: true } : {}),
    });
    case 'setAutoStart': return setAutoStart(actor, ws, input.mode, input.agent);
    case 'setAgentPriority': return setAgentPriority(actor, ws, input.priority);
    case 'setWorkers': return setWorkers(actor, ws, input.maxParallel);
    case 'setProjectCode': return setProjectCode(actor, ws, input);
    case 'repoBranches': return listRepoBranches(actor, ws, input.repoUrl);
    case 'startTask': return startTask(actor, ws, input);
  }
}

// ---------------------------------------------------------------- runner protocol (device token)

export interface DeviceActor { workspaceId: string; deviceId: string }

export async function authenticateDevice(authorization: string | undefined): Promise<DeviceActor> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(authorization ?? '')?.[1] ?? '';
  const m = /^(?:brd|ygd)_([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{20,100})$/.exec(bearer);
  const fail = () => new AppError('unauthenticated', 'Invalid device token');
  if (!m) throw fail();
  const [, workspaceId, deviceId, secret] = m as unknown as [string, string, string, string];
  const stored = await secretsCol(workspaceId).doc(deviceId).get();
  if (!stored.exists) throw fail();
  const a = Buffer.from(sha256(secret), 'hex');
  const b = Buffer.from(String(stored.get('hash')), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw fail();
  return { workspaceId, deviceId };
}

async function loadDevice(d: DeviceActor, tx?: Transaction) {
  const ref = devicesCol(d.workspaceId).doc(d.deviceId);
  const device = deviceFrom(d.deviceId, (await (tx ? tx.get(ref) : ref.get())).data());
  if (!device) throw new AppError('unauthenticated', 'Device was removed');
  return { ref, device };
}

/** Device check-in: records what the runner has, keeps leases alive, and says which runs to stop. */
export async function heartbeat(d: DeviceActor, raw: unknown) {
  const input = parse(runnerHeartbeatSchema, raw);
  const { ref, device } = await loadDevice(d);
  const t = now();
  const mine = await runsCol(d.workspaceId).where('deviceId', '==', d.deviceId).where('status', 'in', ['starting', 'running']).limit(32).get();
  const active = new Set(mine.docs.map((r) => r.id));
  const reported = [...new Set(input.activeRunIds)];
  const stop: string[] = [];
  for (const id of reported) if (!active.has(id)) stop.push(id);
  const batch = db.batch();
  for (const r of mine.docs) {
    if (reported.includes(r.id) && r.get('status') === 'starting') batch.update(r.ref, { leaseExpiresAt: t + RUN_CLAIM_LEASE_MS });
  }
  batch.update(ref, {
    lastSeenAt: t, runnerVersion: input.runnerVersion, hostname: input.hostname, platform: input.platform, agents: input.agents,
    localProjects: input.localProjects, accounts: input.accounts, runAsEmails: input.runAsEmails.map((e) => e.toLowerCase()), allowAnyUser: input.allowAnyUser,
    activeRunIds: [...active],
  });
  await batch.commit();
  // Runs that ended on the server side (canceled in Brainiac, or failed by the sweeper) — the runner stops them.
  const ended = stop.length ? await db.getAll(...stop.map((id) => runsCol(d.workspaceId).doc(id))) : [];
  const replies = await runsCol(d.workspaceId).where('deviceId', '==', d.deviceId).where('pendingInput', '==', true).limit(5).get();
  // Merged runs: this device removes their worktrees (told once).
  const merged = await runsCol(d.workspaceId).where('deviceId', '==', d.deviceId).where('cleanupWorktree', '==', true).limit(20).get();
  if (merged.size) {
    const clear = db.batch();
    for (const r of merged.docs) clear.update(r.ref, { cleanupWorktree: false });
    await clear.commit();
  }
  return {
    cleanup: merged.docs.map((r) => r.id),
    inputs: device.paused ? [] : replies.docs.filter((r) => ['running', 'review'].includes(r.get('status') as string)).map((r) => r.id),
    picks: device.paused ? [] : await pickRequests(d.workspaceId, d.deviceId),
    device: { id: device.id, name: device.name, adapter: device.adapter, maxConcurrent: device.maxConcurrent, paused: device.paused, repos: device.repos },
    stop: ended.map((s) => ({ runId: s.id, status: (s.get('status') as AgentRunStatus | undefined) ?? 'canceled', cancel: !s.exists || s.get('status') === 'canceled' })),
  };
}

/** Takes the oldest queued run this device may work on, or returns null. */
export async function claim(d: DeviceActor): Promise<ClaimedRun | null> {
  const ws = d.workspaceId;
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await db.runTransaction(async (tx) => {
      const { ref: deviceRef, device } = await loadDevice(d, tx);
      if (device.paused || await isWorkspacePaused(ws, tx)) return null;
      const working = await tx.get(runsCol(ws).where('deviceId', '==', d.deviceId).where('status', 'in', ['starting', 'running']).limit(32));
      // A run waiting for someone's answer doesn't hold up the next one.
      if (working.docs.filter((r) => !r.get('waiting')).length >= device.maxConcurrent) return null;
      const next = await tx.get(runsCol(ws).where('candidateDeviceIds', 'array-contains', d.deviceId).where('status', '==', 'queued').orderBy('createdAt', 'asc').limit(25));
      // Each person has their own limit of runs working at once, wherever they run: the oldest run whose person has room goes first.
      const room = new Map<string, boolean>();
      const prefs = new Map<string, AgentPref | undefined>();
      let snap: (typeof next.docs)[number] | undefined;
      for (const candidate of next.docs) {
        const uid = candidate.get('runAsUserId') as string;
        if (!room.has(uid)) {
          const pref = (await tx.get(db.doc(`${wsPath(ws)}/agentPrefs/${uid}`))).data() as AgentPref | undefined;
          prefs.set(uid, pref);
          const limit = userParallelLimit(pref);
          const busy = await tx.get(runsCol(ws).where('runAsUserId', '==', uid).where('status', 'in', ['starting', 'running']).limit(MAX_USER_PARALLEL * 4));
          room.set(uid, busy.docs.filter((r) => !r.get('waiting')).length < limit);
        }
        if (room.get(uid)) { snap = candidate; break; }
      }
      if (!snap) return null;
      const run = snap.data() as AgentRun;
      const runPref = prefs.get(run.runAsUserId);
      // A command device without a mapping clones the repository itself.
      const mapping = device.repos[run.repoId] ?? (device.adapter === 'command' ? { paradevProjectId: null, path: null } : undefined);
      const repo = (await tx.get(reposCol(ws).doc(run.repoId))).data() as AgentRepo | undefined;
      const prompt = (await tx.get(promptRef(snap.ref))).get('prompt') as string | undefined;
      const t = now();
      if (!mapping || !repo || !prompt) {
        // The device's setup changed after dispatch: let another candidate take it, or fail it.
        const left = run.candidateDeviceIds.filter((id) => id !== d.deviceId);
        if (left.length) tx.update(snap.ref, { candidateDeviceIds: left, updatedAt: t });
        else await finishRunTx(tx, ws, snap.ref, run, { status: 'failed', error: !repo ? 'The repository was removed' : 'The repository is no longer set up on this device' }, t, null);
        return 'retry' as const;
      }
      tx.update(snap.ref, {
        status: 'starting', deviceId: d.deviceId, deviceName: device.name, candidateDeviceIds: [d.deviceId],
        claimedAt: t, leaseExpiresAt: t + RUN_CLAIM_LEASE_MS, updatedAt: t,
      });
      tx.update(deviceRef, { activeRunIds: FieldValue.arrayUnion(snap.id), lastSeenAt: t });
      addEvent(tx, snap.ref, { kind: 'status', status: 'starting', message: `Claimed by ${device.name}` }, t);
      const base = publicHookBase();
      return {
        run: {
          id: run.id, issueId: run.issueId, identifier: run.identifier, issueTitle: run.issueTitle, branch: run.branch, baseBranch: run.baseBranch,
          agent: run.agent, model: run.model, effort: run.effort, runAsEmail: run.runAsEmail, attempt: run.attempt, repoId: run.repoId, repoName: run.repoName,
          followUp: run.followUp ?? null, own: run.runAsUserId === device.createdBy, autoPr: run.autoPr ?? false,
          ...(runPref?.priority?.length ? { agentPriority: userAgentPriority(runPref) } : {}),
        },
        attachments: [],
        prompt, repo: { repoUrl: repo.repoUrl, setupCommand: repo.setupCommand, testCommand: repo.testCommand }, mapping,
        issueUrl: base ? `${base}/${ws}/issue/${run.identifier}` : null,
      } satisfies ClaimedRun;
    });
    if (result !== 'retry') return result && { ...result, attachments: await taskFiles(ws, result.run.issueId) };
  }
  return null;
}

/** The task's uploaded files. The runner is on this PC (the server only listens locally), so it gets their paths. */
export async function taskFiles(ws: string, issueId: string, only?: string[]) {
  const issue = `${wsPath(ws)}/issues/${issueId}`;
  const snap = await db.collection(`${issue}/attachments`).where('state', '==', 'ready').limit(50).get();
  const files: { name: string; path: string }[] = [];
  for (const d of only ? snap.docs.filter((x) => only.includes(x.id)) : snap.docs.slice(0, 20)) {
    const name = d.get('fileName') as string;
    // A file that can't be fetched (offline, not shared yet) is left out rather than failing the run.
    const path = await bucket.file(`${issue}/attachments/${d.id}/${name}`).localPath().catch(() => null);
    if (path) files.push({ name, path });
  }
  return files;
}

/** The repository's review status (by name, in the issue's team), unless the issue is already in it. */
export async function findReviewStatus(tx: Transaction, ws: string, issue: { teamId: string; statusId: string }, name: string | undefined) {
  if (!name) return null;
  const statuses = await tx.get(db.collection(`${wsPath(ws)}/statuses`).where('teamId', '==', issue.teamId).limit(100));
  const match = statuses.docs.find((s) => String(s.get('name')).toLowerCase() === name.toLowerCase());
  const category = STATUS_CATEGORIES.find((c) => c === match?.get('category'));
  return match && category && match.id !== issue.statusId ? { id: match.id, category, name: String(match.get('name')) } : null;
}

/** Progress from the device or its agent (`brainiac-runner report`). */
export async function report(d: DeviceActor, runId: string, raw: unknown) {
  const result = await record(d, runId, raw);
  if (result.status === 'review' && !result.ignored) await openPullRequest(d.workspaceId, runId);
  return result;
}

/** For a run started from In progress. If GitHub refuses, the task says why and Raise PR stays available. */
async function openPullRequest(ws: string, runId: string) {
  const run = (await runsCol(ws).doc(runId).get()).data() as AgentRun | undefined;
  if (!run?.autoPr || run.pr?.state === 'open') return;
  try {
    await raisePr({ uid: run.runAsUserId, email: null, via: 'web' }, ws, {
      runId, base: run.baseBranch, title: `${run.identifier}: ${run.issueTitle}`.slice(0, 200), body: run.summary ?? '',
    });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await db.runTransaction(async (tx) => {
      const ref = db.doc(`${wsPath(ws)}/issues/${run.issueId}`);
      const task = (await tx.get(ref)).data() as StoredIssue | undefined;
      const blocked = task && ['unstarted', 'started'].includes(task.statusCategory) ? await findBlockedStatus(tx, ws, task.teamId) : undefined;
      if (task && blocked) tx.update(ref, { statusId: blocked, ...statusTransitionPatch(task, 'blocked', now()), updatedAt: now(), lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
      agentComment(tx, ws, run.issueId, `**The pull request was not opened.** ${why}\nThe branch \`${run.branch}\` is pushed: press **Raise PR** on the task to try again.`, now());
    });
  }
}

async function record(d: DeviceActor, runId: string, raw: unknown): Promise<{ status: AgentRunStatus; ignored?: boolean }> {
  const input = parse(runnerReportSchema, raw);
  const ws = d.workspaceId;
  const ref = runsCol(ws).doc(runId);
  return db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as AgentRun | undefined;
    if (!run || run.deviceId !== d.deviceId) throw new AppError('not-found', 'Run not found');
    if (run.status === 'canceled' || run.status === 'failed') return { status: run.status, ignored: true };
    const next: AgentRunStatus = input.status ?? (run.status === 'starting' && (input.externalId || input.message || input.prUrl) ? 'running' : run.status);
    if (!canTransitionRun(run.status, next)) throw new AppError('failed-precondition', `Cannot move a ${run.status} run to ${next}`);
    const repo = (await tx.get(reposCol(ws).doc(run.repoId))).data() as AgentRepo | undefined;
    const issueSnap = await tx.get(issueRef(ws, run.issueId));
    const issue = issueSnap.data() as StoredIssue | undefined;
    // One document per file and task, so running the task again updates it. Read here: a transaction reads before it writes.
    const files = [];
    for (const file of next === 'review' ? input.documents ?? [] : []) {
      const id = `run-file-${run.issueId}-${createHash('sha256').update(file.path).digest('hex').slice(0, 12)}`;
      const docRef = db.doc(`${wsPath(ws)}/documents/${id}`);
      files.push({ ...file, id, ref: docRef, existing: (await tx.get(docRef)).data() });
    }
    // Move the issue to the repository's review status (by name, in the issue's team) when the PR is ready.
    // With a pull request to come (any GitHub repository), the task waits in its current status until that PR can be merged
    // (see pull-requests.ts). Elsewhere there is no Merge button to wait for.
    const awaitsChecks = Boolean(run.autoPr || run.prUrl || input.prUrl || run.pr) || /^https:\/\/github\.com\//i.test(repo?.repoUrl ?? '');
    const reviewStatus = next === 'review' && run.status !== 'review' && !awaitsChecks && issue && repo
      ? await findReviewStatus(tx, ws, issue, repo.reviewStatusName) : null;
    if (next === 'failed') {
      await finishRunTx(tx, ws, ref, run, { status: 'failed', error: input.error ?? input.message ?? 'The agent reported a failure', summary: input.summary ?? run.summary }, now(), null);
      return { status: 'failed' as const };
    }
    const t = now();
    let resumed: string | undefined;
    if (next === 'running' && run.status === 'starting' && issue?.statusCategory === 'blocked') {
      const statuses = await tx.get(db.collection(`${wsPath(ws)}/statuses`).where('teamId', '==', issue.teamId).limit(100));
      resumed = statuses.docs.filter((s) => s.get('category') === 'started')
        .sort((a, b) => (a.get('position') as number) - (b.get('position') as number))[0]?.id;
    }
    if (resumed && issue) tx.update(issueSnap.ref, { statusId: resumed, ...statusTransitionPatch(issue, 'started', t), updatedAt: t, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
    const patch: Partial<AgentRun> & Record<string, unknown> = { updatedAt: t, status: next, ...(next === 'review' ? { waiting: false, retry: false } : {}) };
    if (next !== run.status) addEvent(tx, ref, { kind: 'status', status: next, message: next === 'running' ? 'Agent started working' : next === 'review' ? 'Ready for review' : next }, t);
    if (next === 'running' && !run.startedAt) {
      patch.startedAt = t;
      patch.leaseExpiresAt = null;
      notify(tx, ws, [run.requestedBy, run.runAsUserId], run, `Task started on ${run.identifier}: ${run.issueTitle}`.slice(0, 240), t);
    }
    if (input.externalId) patch.externalId = input.externalId;
    if (input.externalUrl) patch.externalUrl = input.externalUrl;
    if (input.summary) patch.summary = input.summary;
    if (input.message) addEvent(tx, ref, { kind: 'log', message: input.message }, t);
    const prUrl = input.prUrl ?? run.prUrl;
    if (input.prUrl && input.prUrl !== run.prUrl) {
      patch.prUrl = input.prUrl;
      addEvent(tx, ref, { kind: 'pr', message: input.prUrl }, t);
      agentComment(tx, ws, run.issueId, `Pull request opened: ${input.prUrl}`, t);
    }
    const preview = input.previewUrl ?? (prUrl && !run.previewUrl && repo ? previewUrlFor(repo.previewUrlTemplate, { branch: run.branch, identifier: run.identifier, pr: prNumberFromUrl(prUrl) }) : null);
    if (preview && preview !== run.previewUrl) {
      patch.previewUrl = preview;
      addEvent(tx, ref, { kind: 'preview', message: preview }, t);
      agentComment(tx, ws, run.issueId, `Preview: ${preview}`, t);
    }
    if (next === 'review' && run.status !== 'review') {
      patch.finishedAt = t;
      const summary = input.summary ?? run.summary;
      agentComment(tx, ws, run.issueId, [`**Ready for review** · branch \`${run.branch}\` into \`${run.baseBranch}\``, prUrl ? `Pull request: ${prUrl}` : run.autoPr ? '' : 'Raise the pull request from the agent panel on this task.', (patch.previewUrl ?? run.previewUrl) ? `Preview: ${patch.previewUrl ?? run.previewUrl}` : '', summary ? `\n${summary}` : ''].filter(Boolean).join('\n'), t);
      // What the agent wrote up (findings, research, notes) is kept as a project document, so it shows on the Docs page.
      if (summary && summary.trim().length >= 20) {
        const title = `${run.identifier}: ${run.issueTitle} — agent notes`.slice(0, 200);
        tx.set(db.doc(`${wsPath(ws)}/documents/run-${run.id}`), {
          id: `run-${run.id}`, title, content: summary.trim() + '\n', parentId: null, projectId: null, teamId: run.teamId, restricted: run.teamPrivate, icon: null,
          authorId: run.runAsUserId, lastEditedBy: run.runAsUserId, version: 1, createdAt: t, updatedAt: t, archivedAt: null,
          searchTokens: buildSearchTokens(title, summary), issueIds: [], source: 'agent', // the title names the task; the rules refuse a link on create
        });
      }
      notify(tx, ws, [run.requestedBy, run.runAsUserId], run, prUrl ? `PR ready for review on ${run.identifier}` : `${run.identifier} is ready: raise the pull request`, t);
      const brief = briefsCol(ws).doc(run.issueId);
      tx.set(brief, { activeRunId: null }, { merge: true });
      if (reviewStatus && issue) {
        tx.update(issueSnap.ref, {
          statusId: reviewStatus.id, ...statusTransitionPatch(issue, reviewStatus.category, t, { statusName: reviewStatus.name, isReview: true }), updatedAt: t,
          lastActorId: AGENT_ACTOR_ID, lastVia: 'agent',
        });
      }
    }
    if (next === 'running' && run.status === 'review') {
      tx.set(briefsCol(ws).doc(run.issueId), { activeRunId: run.id }, { merge: true });
      patch.finishedAt = null;
    }
    for (const file of files) {
      const heading = /^#\s+(.+)$/m.exec(file.content)?.[1]?.trim();
      const title = (heading || docTitleFromFile(file.path.split('/').at(-1)!)).slice(0, 200);
      const saved = { title, content: file.content, lastEditedBy: run.runAsUserId, updatedAt: t, searchTokens: buildSearchTokens(title, file.content) };
      if (file.existing) tx.update(file.ref, { ...saved, version: Number(file.existing.version ?? 1) + 1 });
      else {
        tx.set(file.ref, {
          ...saved, id: file.id, parentId: null, projectId: null, teamId: run.teamId, restricted: run.teamPrivate, icon: null,
          authorId: run.runAsUserId, version: 1, createdAt: t, archivedAt: null, issueIds: [], source: 'agent',
        });
      }
    }
    tx.update(ref, patch);
    return { status: next };
  });
}

/** Runs claimed but never launched (device crashed or went offline) go back to the queue, or fail after 3 tries. */
export async function sweepStaleRuns(limit = 100) {
  const t = now();
  const stale = await db.collectionGroup('agentRuns').where('status', '==', 'starting').where('leaseExpiresAt', '<', t).limit(limit).get();
  let requeued = 0;
  let failed = 0;
  for (const doc of stale.docs) {
    if (isOthers(doc.get('requestedBy'))) continue; // a teammate's run is kept up to date by their PC
    const ws = doc.ref.parent.parent!.id;
    await db.runTransaction(async (tx) => {
      const run = (await tx.get(doc.ref)).data() as AgentRun | undefined;
      if (!run || run.status !== 'starting' || (run.leaseExpiresAt ?? Infinity) >= t) return;
      if (run.attempt >= MAX_RUN_ATTEMPTS) {
        await finishRunTx(tx, ws, doc.ref, run, { status: 'failed', error: `The device did not start the agent after ${MAX_RUN_ATTEMPTS} attempts` }, t, null);
        failed++;
        return;
      }
      tx.update(doc.ref, { status: 'queued', deviceId: null, deviceName: null, attempt: run.attempt + 1, leaseExpiresAt: null, claimedAt: null, updatedAt: t });
      if (run.deviceId) tx.update(devicesCol(ws).doc(run.deviceId), { activeRunIds: FieldValue.arrayRemove(run.id) });
      addEvent(tx, doc.ref, { kind: 'status', status: 'queued', message: `${run.deviceName ?? 'The device'} did not start it in time; queued again` }, t);
      requeued++;
    });
  }
  return { requeued, failed };
}
