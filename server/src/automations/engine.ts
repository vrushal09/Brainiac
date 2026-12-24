import { createHash } from 'node:crypto';
import { FieldValue, type DocumentReference, type Transaction } from '@brainiac/localdb/admin';
import {
  AUTOMATION_ACTOR_ID, automationChainCanRun, automationInScope, evaluateAutomation, isRole,
  MAX_AUTOMATION_DEPTH, MAX_AUTOMATION_RUNS_PER_HOUR, MAX_WORKSPACE_AUTOMATIONS, memberCanSeeTeam, STATUS_CATEGORIES,
  statusTransitionPatch, webhookTeamMatches, type AutomationAction, type AutomationEvent, type Issue, type Project,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { assertCanSeeTeam, authorize, require, type WorkspaceContext, isWorkspacePaused } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import {
  AUTOMATION_PERMISSION, AUTOMATION_RUN_RETENTION_MS, automationCollection, automationCreatorRef, storedAutomation,
} from '../services/automations.js';
import { canSeeProject } from '../services/projects.js';
import { enqueueAutomationWebhook } from '../webhooks/enqueue.js';
import { prepareDispatch } from '../services/agents.js';
import type { StoredWebhook } from '../webhooks/store.js';

const HOUR_MS = 3_600_000;
const RATE_ERROR = 'Hourly automation run limit reached';

type AutomationOrigin = { runId: string; name: string; root: string; ancestors: string[] };
export type AutomationIssue = Issue & { teamPrivate?: boolean; lastVia?: string; lastAutomation?: AutomationOrigin };

interface SourceEvent {
  id: string;
  at: number;
  event: Exclude<AutomationEvent, { type: 'preview' }>;
  before?: AutomationIssue;
  after: AutomationIssue;
  origin?: AutomationOrigin;
}

function hash(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

const issueFields = ['priority', 'statusId', 'statusCategory', 'assigneeIds', 'labelIds', 'projectId', 'milestoneId'] as const;

function invalidAction(message: string): never {
  throw new AppError('failed-precondition', message);
}

/** Stage all effects after validation. database requires every transaction read to precede writes. */
async function prepareActions(
  tx: Transaction, ctx: WorkspaceContext, issue: AutomationIssue, teamPrivate: boolean, actions: AutomationAction[], issueId: string,
) {
  const ws = ctx.workspaceId;
  const ref = (collection: string, id: string) => db.doc(`workspaces/${ws}/${collection}/${id}`);
  const members = new Set(actions.flatMap((action) => {
    if (action.type === 'assign_user') return [action.userId];
    return action.type === 'notify_users' ? action.userIds : [];
  }));
  const memberSnaps = members.size ? await tx.getAll(...[...members].map((id) => ref('members', id))) : [];
  const visible = new Set(memberSnaps.filter((snap) => {
    const member = snap.data();
    return member && isRole(member.role) && memberCanSeeTeam(
      { role: member.role, teamIds: member.teamIds, deactivated: member.deactivated }, issue.teamId, teamPrivate,
    );
  }).map((snap) => snap.id));

  const next = { ...issue, assigneeIds: issue.assigneeIds ?? [], labelIds: issue.labelIds ?? [] };
  const comments: string[] = [];
  const notifications = new Set<string>();
  const webhooks = new Map<string, StoredWebhook>();
  const agentRuns: { write(): void }[] = [];
  const applied: AutomationAction[] = [];
  let statusName: string | undefined;

  for (const action of actions) {
    if (issueMutation(action)) require(ctx, 'issues.update');
    switch (action.type) {
      case 'set_status': {
        if (next.statusId === action.statusId) continue;
        const status = await tx.get(ref('statuses', action.statusId));
        const category = STATUS_CATEGORIES.find((candidate) => candidate === status.get('category'));
        if (status.get('teamId') !== issue.teamId || !category) invalidAction('Unknown status for issue team');
        next.statusId = action.statusId;
        next.statusCategory = category;
        statusName = status.get('name') as string | undefined;
        break;
      }
      case 'set_priority':
        if (next.priority === action.priority) continue;
        next.priority = action.priority;
        break;
      case 'add_label': {
        if (next.labelIds.includes(action.labelId)) continue;
        const label = await tx.get(ref('labels', action.labelId));
        if (!label.exists || (label.get('teamId') != null && label.get('teamId') !== issue.teamId)) {
          invalidAction('Unknown label for issue team');
        }
        if (next.labelIds.length >= 30) invalidAction('Issue label limit reached');
        next.labelIds = [...next.labelIds, action.labelId];
        break;
      }
      case 'remove_label':
        if (!next.labelIds.includes(action.labelId)) continue;
        next.labelIds = next.labelIds.filter((id) => id !== action.labelId);
        break;
      case 'assign_user':
        if (next.assigneeIds.includes(action.userId)) continue;
        if (!visible.has(action.userId)) invalidAction('Assignee cannot see issue team');
        if (next.assigneeIds.length >= 10) invalidAction('Issue assignee limit reached');
        next.assigneeIds = [...next.assigneeIds, action.userId];
        break;
      case 'unassign_user':
        if (!next.assigneeIds.includes(action.userId)) continue;
        next.assigneeIds = next.assigneeIds.filter((id) => id !== action.userId);
        break;
      case 'set_project': {
        if (next.projectId === action.projectId) continue;
        if (action.projectId) {
          const project = await tx.get(ref('projects', action.projectId));
          const data = project.data() as Project | undefined;
          if (!data || data.archivedAt != null || !canSeeProject(ctx, data)) invalidAction('Project is unavailable');
        }
        next.projectId = action.projectId;
        next.milestoneId = null;
        break;
      }
      case 'add_comment':
        require(ctx, 'comments.create');
        comments.push(action.body);
        break;
      case 'notify_users': {
        const userIds = [...new Set(action.userIds)].filter((id) => visible.has(id) && !notifications.has(id));
        if (!userIds.length) continue;
        for (const id of userIds) notifications.add(id);
        applied.push({ ...action, userIds });
        continue;
      }
      case 'send_webhook': {
        require(ctx, 'webhooks.manage');
        if (webhooks.has(action.webhookId)) continue;
        const hook = (await tx.get(ref('webhooks', action.webhookId))).data() as StoredWebhook | undefined;
        if (hook?.enabled !== true || !Number.isFinite(hook.enabledAt) || !webhookTeamMatches(hook.teamIds, [issue.teamId])) {
          invalidAction('Webhook is disabled, missing, or excludes the issue team');
        }
        webhooks.set(action.webhookId, hook);
        break;
      }
      case 'start_agent_run': {
        require(ctx, 'agents.run');
        if (agentRuns.length) continue;
        const plan = await prepareDispatch(tx, ctx, { ...issue, id: issueId }, {
          deviceId: action.deviceId ?? undefined, via: 'automation', requestedBy: ctx.actor.uid, skipWithoutRepo: true,
        });
        if (!plan) continue;
        agentRuns.push(plan);
        break;
      }
    }
    applied.push(action);
  }
  const previous = { ...issue, assigneeIds: issue.assigneeIds ?? [], labelIds: issue.labelIds ?? [] };
  const patch = Object.fromEntries(issueFields
    .filter((key) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(next[key] ?? null))
    .map((key) => [key, next[key]]));
  if (patch.assigneeIds) {
    patch.subscriberIds = [...new Set([...(issue.subscriberIds ?? []), ...next.assigneeIds])].slice(0, 100);
  }
  return { comments, notifications, webhooks, agentRuns, patch, next, applied, statusName };
}

function issueMutation(action: AutomationAction) {
  return action.type !== 'notify_users' && action.type !== 'send_webhook' && action.type !== 'add_comment' && action.type !== 'start_agent_run';
}

function applyEffects(
  tx: Transaction, ws: string, ref: DocumentReference, issue: AutomationIssue, teamPrivate: boolean,
  origin: AutomationOrigin, at: number, effects: Awaited<ReturnType<typeof prepareActions>>,
) {
  if (Object.keys(effects.patch).length) {
    const transition = effects.next.statusId !== issue.statusId
      ? statusTransitionPatch(issue, effects.next.statusCategory, at, { statusName: effects.statusName }) : {};
    tx.update(ref, {
      ...effects.patch, ...transition, updatedAt: at,
      lastActorId: AUTOMATION_ACTOR_ID, lastVia: 'automation', lastAutomation: origin,
    });
  }
  for (const body of effects.comments) {
    const comment = ref.collection('comments').doc();
    tx.create(comment, {
      id: comment.id, issueId: ref.id, authorId: AUTOMATION_ACTOR_ID, authorName: 'Brainiac Automation',
      via: 'automation', lastAutomation: origin, body, mentions: [], reactions: {},
      createdAt: at, updatedAt: at, editedAt: null, deletedAt: null,
    });
  }
  for (const uid of effects.notifications) {
    const notification = db.collection(`users/${uid}/notifications`).doc();
    tx.create(notification, {
      id: notification.id, workspaceId: ws, kind: 'automation', issueId: ref.id, issueIdentifier: issue.identifier,
      title: `${origin.name}: ${issue.identifier} ${issue.title}`, actorId: AUTOMATION_ACTOR_ID, createdAt: at,
      readAt: null, archivedAt: null,
    });
  }
  for (const run of effects.agentRuns) run.write();
  for (const [webhookId, hook] of effects.webhooks) {
    enqueueAutomationWebhook(tx, ws, webhookId, hook, origin.runId, at, issue.teamId, {
      automationId: origin.ancestors.at(-1), automationName: origin.name, issueId: ref.id,
      issueIdentifier: issue.identifier, teamId: issue.teamId, teamPrivate,
    });
  }
}

export async function runAutomation(ref: DocumentReference, issueId: string, source: SourceEvent) {
  const ancestors = source.origin?.ancestors ?? [];
  if (!automationChainCanRun(ancestors, ref.id)) return;
  const ws = ref.parent.parent!.id;
  const root = source.origin?.root ?? hash(ws, issueId, source.id);
  const runId = hash(root, ref.id);
  const runRef = ref.collection('runs').doc(runId);
  const issueRef = db.doc(`workspaces/${ws}/issues/${issueId}`);

  return db.runTransaction(async (tx) => {
    if (await isWorkspacePaused(ws, tx)) return;
    const config = storedAutomation(await tx.get(ref));
    if (!config || config.updatedAt > source.at
      || !evaluateAutomation(config, source.event, source.before, source.after).length) return;
    const at = now();
    if (at - source.at >= AUTOMATION_RUN_RETENTION_MS || (await tx.get(runRef)).exists) return;
    const originCreator = await tx.get(automationCreatorRef(ws, ref.id));
    if (originCreator.get('uid') !== config.createdBy || originCreator.get('generation') !== config.creatorMembershipGeneration) return;
    const issue = (await tx.get(issueRef)).data() as AutomationIssue | undefined;
    if (!issue || issue.teamId !== source.after.teamId || !automationInScope(config, issue)) return;
    const actions = source.event.type === 'issue.due_soon'
      ? evaluateAutomation(config, source.event, undefined, issue) : config.actions;
    if (!actions.length) return;
    const rateWindow = Math.floor(at / HOUR_MS);
    const rateCount = config.rateWindow === rateWindow ? config.rateCount ?? 0 : 0;
    if (rateCount >= MAX_AUTOMATION_RUNS_PER_HOUR) {
      if (config.lastError !== RATE_ERROR) tx.update(ref, { lastError: RATE_ERROR });
      return 'capped' as const;
    }

    let error: string | undefined;
    let effects: Awaited<ReturnType<typeof prepareActions>> | undefined;
    let teamPrivate = true;
    try {
      const ctx = await authorize({ uid: config.createdBy, email: null, via: 'automation' }, ws, AUTOMATION_PERMISSION, tx);
      if ((ctx.member.membershipGeneration ?? 0) !== config.creatorMembershipGeneration) {
        throw new AppError('permission-denied', 'Creator membership changed');
      }
      const team = await tx.get(db.doc(`workspaces/${ws}/teams/${issue.teamId}`));
      if (!team.exists || team.get('archivedAt') != null) invalidAction('Issue team is unavailable');
      teamPrivate = issue.teamPrivate !== false || team.get('private') !== false;
      assertCanSeeTeam(ctx, issue.teamId, teamPrivate);
      effects = await prepareActions(tx, ctx, issue, teamPrivate, actions, issueId);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      error = e.code === 'permission-denied' || e.code === 'not-found'
        ? 'Automation creator lacks current permission or team access' : e.message;
    }

    if (effects) {
      const origin = { name: config.name, runId, root, ancestors: [...ancestors, ref.id] };
      applyEffects(tx, ws, issueRef, issue, teamPrivate, origin, at, effects);
    }
    tx.create(runRef, {
      at, issueId, actions: effects?.applied ?? [], ...(error ? { error } : {}),
      automationRunExpireAt: new Date(at + AUTOMATION_RUN_RETENTION_MS),
    });
    tx.update(ref, {
      rateWindow, rateCount: rateCount + 1, lastRunAt: at, lastError: error ?? FieldValue.delete(),
      ...(effects ? { runCount: FieldValue.increment(1) } : {}),
    });
  });
}

export async function runEventAutomations(ws: string, issueId: string, source: SourceEvent) {
  if ((source.origin?.ancestors.length ?? 0) >= MAX_AUTOMATION_DEPTH) return;
  const configs = await automationCollection(ws).where('enabled', '==', true).limit(MAX_WORKSPACE_AUTOMATIONS).get();
  for (const doc of configs.docs) {
    const config = storedAutomation(doc);
    if (config && evaluateAutomation(config, source.event, source.before, source.after).length) {
      await runAutomation(doc.ref, issueId, source);
    }
  }
}
