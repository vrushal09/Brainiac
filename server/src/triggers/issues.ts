/**
 * Issue write trigger: the single place that derives
 *  - activity history (issues/{id}/activity)
 *  - notifications (users/{uid}/notifications) for assignment, status change, mentions
 *  - project progress counters (projects/{id}.issueCount / completedIssueCount)
 * Server-authored so clients cannot forge history. Idempotent per event id.
 */
import type { DocumentReference, WriteBatch } from '@yg/localdb/admin';
import { messageAssignees, messageChanges, messageComment } from '../services/assignment-message.js';
import { onAssignment } from '../services/auto-start.js';
import { syncBrainiacStatusToGithub } from '../github/issues.js';
import { mergeOnDone } from '../services/pull-requests.js';
import { FieldValue } from '@yg/localdb/admin';
import { onDocumentCreated, onDocumentWritten } from '../platform/events.js';
import { automationIssueChanged, idSchema, issueWebhookChanges, isClosed, isRole, memberCanSeeTeam, type Issue, type StatusCategory } from '@yg/domain';
import { runEventAutomations, type AutomationIssue } from '../automations/engine.js';
import { db, now, REGION } from '../core/admin.js';
import { enqueueWebhookChanges } from '../webhooks/enqueue.js';

const TRACKED: (keyof Issue)[] = [
  'title', 'description', 'type', 'statusId', 'priority', 'assigneeIds', 'labelIds', 'projectId',
  'milestoneId', 'cycleId', 'parentId', 'estimate', 'startDate', 'dueDate', 'archivedAt', 'deletedAt', 'customFields',
];

function eq(a: unknown, b: unknown) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Recipients must be current, active members who can see the issue's team (YG-03). Client-supplied
 * ids (assignees, subscribers, mentions) are untrusted: validated, de-duplicated and bounded.
 */
async function authorizedRecipients(ws: string, issue: { teamId: string; teamPrivate?: unknown }, uids: Iterable<string>) {
  const ids = [...new Set(uids)].filter((u) => idSchema.safeParse(u).success).slice(0, 100);
  if (!ids.length) return new Set<string>();
  const snaps = await db.getAll(...ids.map((u) => db.doc(`workspaces/${ws}/members/${u}`)));
  return new Set(snaps.filter((m) => {
    const d = m.data();
    return d && isRole(d.role) && memberCanSeeTeam({ role: d.role, teamIds: d.teamIds, deactivated: d.deactivated }, issue.teamId, issue.teamPrivate !== false); // missing => private (fail closed)
  }).map((m) => m.id));
}

/** Marker is created in the same batch as the side effects, so duplicate deliveries can't both commit (YG-20). */
async function commitOnce(batch: WriteBatch) {
  try {
    await batch.commit();
  } catch (error) {
    if ((error as { code?: number }).code === 6) return; // ALREADY_EXISTS: another delivery won
    throw error;
  }
}

/** Pure diff → activity records (exported for unit tests). */
export function diffIssue(before: Partial<Issue> | undefined, after: Partial<Issue> | undefined) {
  if (!before && after) return [{ kind: 'created' as const, field: null, from: null, to: null }];
  if (!after) return [];
  const out: { kind: 'updated' | 'archived' | 'restored' | 'deleted'; field: string | null; from: unknown; to: unknown }[] = [];
  for (const f of TRACKED) {
    if (eq(before![f], after[f])) continue;
    if (f === 'archivedAt') out.push({ kind: after.archivedAt ? 'archived' : 'restored', field: null, from: null, to: null });
    else if (f === 'deletedAt') out.push({ kind: after.deletedAt ? 'deleted' : 'restored', field: null, from: null, to: null });
    // Description diffs can be large: record that it changed, not the content.
    else if (f === 'description') out.push({ kind: 'updated', field: f, from: null, to: null });
    else out.push({ kind: 'updated', field: f, from: before![f] ?? null, to: after[f] ?? null });
  }
  return out;
}

function counts(i: Partial<Issue> | undefined) {
  if (!i || !i.projectId || i.archivedAt || i.deletedAt) return null;
  return { projectId: i.projectId, done: i.statusCategory === 'completed' ? 1 : 0 };
}

export const onIssueWritten = onDocumentWritten(
  { document: 'workspaces/{ws}/issues/{issueId}', region: REGION, maxInstances: 3, retry: false },
  async (event) => {
    const { ws, issueId } = event.params;
    const before = event.data?.before.exists ? (event.data.before.data() as AutomationIssue & { lastActorId?: string }) : undefined;
    const after = event.data?.after.exists ? (event.data.after.data() as AutomationIssue & { lastActorId?: string }) : undefined;
    // A task arriving with a transferred project brings its history and notifies nobody.
    if (!before && (after as { transferredFrom?: string } | undefined)?.transferredFrom) return;
    const origin = after?.lastVia === 'automation' ? after.lastAutomation : undefined;
    const marker = db.doc(`_server/events/processed/${event.id}`);
    if ((await marker.get()).exists) return;

    const actorId = after?.lastActorId ?? before?.lastActorId ?? 'system';
    const via = after?.lastVia ?? 'system';
    const t = now();
    const batch = db.batch();
    batch.create(marker, { at: t, expireAt: new Date(t + 7 * 86_400_000) });

    // 1) Activity
    const entries = diffIssue(before, after);
    const issueRef = db.doc(`workspaces/${ws}/issues/${issueId}`);
    for (const e of entries.slice(0, 20)) {
      const ref = issueRef.collection('activity').doc();
      batch.set(ref, { id: ref.id, issueId, actorId, via, ...(origin ? { actorName: origin.name, automationRunId: origin.runId } : via === 'agent' ? { actorName: 'Brainiac Agent' } : via === 'github' ? { actorName: 'GitHub' } : {}), ...e, createdAt: t });
    }

    // 2) Project counters
    const cb = counts(before);
    const ca = counts(after);
    if (JSON.stringify(cb) !== JSON.stringify(ca)) {
      // Only count into projects that exist (never create orphan project docs from an unchecked id — YG-08).
      const refs = [cb, ca].map((c) => (c && idSchema.safeParse(c.projectId).success ? db.doc(`workspaces/${ws}/projects/${c.projectId}`) : null));
      const present = refs.some(Boolean) ? await db.getAll(...refs.filter((r) => r !== null)) : [];
      const exists = (r: DocumentReference | null) => r !== null && present.some((p) => p.ref.path === r.path && p.exists);
      if (cb && exists(refs[0]!)) batch.update(refs[0]!, { issueCount: FieldValue.increment(-1), completedIssueCount: FieldValue.increment(-cb.done) });
      if (ca && exists(refs[1]!)) batch.update(refs[1]!, { issueCount: FieldValue.increment(1), completedIssueCount: FieldValue.increment(ca.done) });
    }

    // 3) Notifications (never notify the actor about their own change)
    if (after && !after.draft) {
      const newAssignees = (after.assigneeIds ?? []).filter((a) => !(before?.assigneeIds ?? []).includes(a)).slice(0, 10);
      const statusChanged = Boolean(before && before.statusId !== after.statusId);
      const allowed = await authorizedRecipients(ws, after, [...newAssignees, ...(statusChanged ? (after.subscriberIds ?? []).slice(0, 50) : [])]);
      const notify = (uid: string, kind: string, title: string) => {
        if (uid === actorId || !allowed.has(uid)) return;
        const ref = db.collection(`users/${uid}/notifications`).doc();
        batch.set(ref, {
          id: ref.id, workspaceId: ws, kind, issueId, issueIdentifier: after.identifier, title,
          actorId, createdAt: t, readAt: null, archivedAt: null,
        });
      };
      for (const a of newAssignees) notify(a, 'assigned', `${after.identifier} assigned to you: ${after.title}`);
      if (statusChanged) {
        const cat: StatusCategory = after.statusCategory;
        for (const s of (after.subscriberIds ?? []).slice(0, 50)) {
          if (newAssignees.includes(s)) continue;
          notify(s, 'status_changed', `${after.identifier} ${isClosed(cat) ? 'was ' + cat : 'moved'}: ${after.title}`);
        }
      }
    }
    // Webhooks must never block activity, counters or notifications in the same batch.
    await enqueueWebhookChanges(
      batch, ws, event.id, event.data?.after.updateTime?.toMillis() ?? Date.parse(event.time),
      issueWebhookChanges(issueId, before, after),
    ).catch((error: unknown) => console.error('Webhook enqueue failed', ws, issueId, error instanceof Error ? error.message : error));
    await commitOnce(batch);

    // A direct message about the task, from whoever assigned it.
    await messageAssignees(ws, event.id, actorId, before, after).catch(
      (error: unknown) => console.error('Assignment message failed', ws, issueId, error instanceof Error ? error.message : error),
    );

    await messageChanges(ws, event.id, actorId, before, after).catch(
      (error: unknown) => console.error('Change message failed', ws, issueId, error instanceof Error ? error.message : error),
    );

    // 4) Assigned to someone with an AI agent connected: start it (or ask them).
    await onAssignment(ws, issueId, before, after).catch(
      (error: unknown) => console.error('Automatic agent start failed', ws, issueId, error instanceof Error ? error.message : error),
    );

    // 5) Put into Done by a person: merge the task's pull request, delete its branch, clean up the worktree.
    await mergeOnDone(ws, issueId, before, after).catch(
      (error: unknown) => console.error('Merge on Done failed', ws, issueId, error instanceof Error ? error.message : error),
    );

    // 6) Synced GitHub issue whose status changed in Brainiac: push open/closed state back to GitHub.
    await syncBrainiacStatusToGithub(ws, issueId, before, after).catch(
      (error: unknown) => console.error('GitHub status sync failed', ws, issueId, error instanceof Error ? error.message : error),
    );

    if (after && automationIssueChanged(before, after)) {
      await runEventAutomations(ws, issueId, {
        id: `issue:${event.data?.after.updateTime?.valueOf() ?? event.id}`,
        at: event.data?.after.updateTime?.toMillis() ?? Date.parse(event.time),
        event: { type: 'issue.written' }, before, after, origin,
      }).catch((error: unknown) => console.error(
        'Issue automation execution failed', ws, issueId, event.id, error instanceof Error ? error.name : 'UnknownError',
      ));
    }
  },
);

export const onCommentCreated = onDocumentCreated(
  { document: 'workspaces/{ws}/issues/{issueId}/comments/{commentId}', region: REGION, maxInstances: 3 },
  async (event) => {
    const { ws, issueId } = event.params;
    const c = event.data?.data();
    if (!c || c.transferred) return;
    const marker = db.doc(`_server/events/processed/${event.id}`);
    if ((await marker.get()).exists) return;
    const issueRef = db.doc(`workspaces/${ws}/issues/${issueId}`);
    const issue = (await issueRef.get()).data() as AutomationIssue | undefined;
    if (!issue) return;
    const origin = c.via === 'automation' ? c.lastAutomation as AutomationIssue['lastAutomation'] : undefined;
    const t = now();
    const batch = db.batch();
    batch.create(marker, { at: t, expireAt: new Date(t + 7 * 86_400_000) });
    const actRef = issueRef.collection('activity').doc();
    batch.set(actRef, { id: actRef.id, issueId, actorId: c.authorId, via: c.via ?? 'web', ...(origin ? { actorName: origin.name, automationRunId: origin.runId } : c.via === 'agent' ? { actorName: 'Brainiac Agent' } : {}), kind: 'commented', field: null, from: null, to: c.id, createdAt: t });

    // Mentions and subscribers are untrusted ids: only active members who can see this team.
    const mentionIds: string[] = Array.isArray(c.mentions) ? c.mentions.filter((m: unknown) => typeof m === 'string').slice(0, 50) : [];
    const subscribers = (issue.subscriberIds ?? []).slice(0, 100);
    const allowed = await authorizedRecipients(ws, issue, [...subscribers, ...mentionIds].slice(0, 100));
    const recipients = new Map<string, 'mentioned' | 'commented'>();
    for (const s of subscribers) if (allowed.has(s)) recipients.set(s, 'commented');
    for (const m of mentionIds) if (allowed.has(m)) recipients.set(m, 'mentioned');
    recipients.delete(c.authorId);
    for (const [uid, kind] of recipients) {
      const ref = db.collection(`users/${uid}/notifications`).doc();
      batch.set(ref, {
        id: ref.id, workspaceId: ws, kind, issueId, issueIdentifier: issue.identifier,
        title: kind === 'mentioned' ? `You were mentioned on ${issue.identifier}` : `New comment on ${issue.identifier}: ${issue.title}`,
        actorId: c.authorId, createdAt: t, readAt: null, archivedAt: null,
      });
    }
    // Commenters become subscribers.
    // Automation and remote (integration) authors aren't members, so they never subscribe.
    if (c.via !== 'automation' && c.via !== 'integration' && c.via !== 'agent' && !(issue.subscriberIds ?? []).includes(c.authorId) && (issue.subscriberIds ?? []).length < 100) {
      batch.update(issueRef, { subscriberIds: FieldValue.arrayUnion(c.authorId) });
    }
    await commitOnce(batch);

    await messageComment(ws, event.id, issue, c as { authorId: string }).catch(
      (error: unknown) => console.error('Comment message failed', ws, issueId, error instanceof Error ? error.message : error),
    );

    if (c.deletedAt == null && !issue.draft && issue.archivedAt == null && issue.deletedAt == null) {
      await runEventAutomations(ws, issueId, {
        id: `comment:${event.params.commentId}:${event.data?.createTime.valueOf() ?? event.id}`,
        at: event.data?.createTime.toMillis() ?? Date.parse(event.time),
        event: { type: 'comment.created' }, after: issue, origin,
      }).catch((error: unknown) => console.error(
        'Comment automation execution failed', ws, issueId, event.id, error instanceof Error ? error.name : 'UnknownError',
      ));
    }
  },
);
