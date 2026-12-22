/**
 * Moving a project (stored as a team) to another workspace. The sender packs it, an owner or admin of the receiving
 * workspace accepts or declines, and accepting unpacks a copy there; the sender's copy is then archived, not deleted.
 * Neither side needs to belong to the other's workspace.
 */
import { z } from 'zod';
import { idSchema, slugSchema } from './model.js';
import { suggestTeamKey } from './logic.js';
import { automationSchema } from './automations.js';

export const MAX_TRANSFER_ISSUES = 2000;
/** Attached files, before compression. */
export const MAX_TRANSFER_FILE_BYTES = 60 * 1024 * 1024;
/** The packed project as stored: compressed and base64. */
export const MAX_TRANSFER_PACKED = 40 * 1024 * 1024;

export const transferAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('find'), workspaceId: idSchema, slug: slugSchema }),
  z.strictObject({ action: z.literal('send'), workspaceId: idSchema, teamId: idSchema, slug: slugSchema }),
  z.strictObject({ action: z.literal('list'), workspaceId: idSchema }),
  z.strictObject({ action: z.enum(['accept', 'decline', 'cancel']), workspaceId: idSchema, transferId: idSchema }),
]);
export type TransferAction = z.input<typeof transferAction>;

export type TransferStatus = 'uploading' | 'pending' | 'accepted' | 'declined' | 'cancelled';

export interface Transfer {
  id: string;
  fromWorkspaceId: string;
  fromName: string;
  fromLogo: string | null;
  toWorkspaceId: string;
  toName: string;
  teamId: string;
  projectName: string;
  issueCount: number;
  fileCount: number;
  parts: number;
  status: TransferStatus;
  createdBy: string;
  createdAt: number;
  decidedAt: number | null;
  /** The sender's copy has been archived and the packed data removed. */
  settledAt: number | null;
}

export interface TransferTarget { workspaceId: string; name: string; logoUrl: string | null }

type Data = Record<string, unknown>;
export interface PackedRecord { id: string; data: Data }
export interface PackedIssue extends PackedRecord {
  comments: PackedRecord[];
  activity: PackedRecord[];
  attachments: (PackedRecord & { contentType: string; bytes: string })[];
}
export interface TransferPack {
  version: 1;
  workspaceId: string;
  team: PackedRecord;
  statuses: PackedRecord[];
  labels: PackedRecord[];
  issues: PackedIssue[];
  relations: PackedRecord[];
  documents: PackedRecord[];
  /** Names of the people in the sending workspace, for comments by those who are not in the receiving one. */
  people: Record<string, string>;
  /** Missing in projects packed by an older build. */
  workflows?: (PackedRecord & { runs: PackedRecord[] })[];
  /** Saved views and rules made for this project only. */
  views?: PackedRecord[];
  automations?: PackedRecord[];
  repos?: PackedRecord[];
}

export interface Receiving {
  workspaceId: string;
  teamId: string;
  actorId: string;
  members: Set<string>;
  /** The receiving workspace's own workspace-wide labels. */
  labels: { id: string; name: string }[];
  takenKeys: string[];
  /** Ids to use for tasks and pages (the old one unless already taken here). */
  issueIds: Map<string, string>;
  documentIds: Map<string, string>;
  now: number;
}

const scoped = (teamId: string, id: string) => `${teamId}-${id}`.slice(0, 128);
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

/** What to write in the receiving workspace. Pure: the same input gives the same records, so a retry overwrites. */
export function unpackProject(pack: TransferPack, to: Receiving) {
  const { teamId, members } = to;
  const known = (ids: unknown) => list(ids).filter((id) => members.has(id));
  const person = (id: unknown) => (typeof id === 'string' && members.has(id) ? id : to.actorId);

  const oldKey = String(pack.team.data.key);
  const key = to.takenKeys.includes(oldKey) ? suggestTeamKey(String(pack.team.data.name), to.takenKeys) : oldKey;
  const team: Data = {
    ...pack.team.data, id: teamId, key, memberIds: pack.team.data.private === true ? [to.actorId] : [],
    archivedAt: null, updatedAt: to.now,
  };

  const statusIds = new Map(pack.statuses.map((s) => [s.id, scoped(teamId, s.id)]));
  const statuses = pack.statuses.map((s) => ({ id: statusIds.get(s.id)!, data: { ...s.data, id: statusIds.get(s.id)!, teamId } }));

  const byName = new Map(to.labels.map((l) => [l.name.toLowerCase(), l.id]));
  const labelIds = new Map<string, string>();
  const labels: PackedRecord[] = [];
  for (const l of pack.labels) {
    const own = byName.get(String(l.data.name).toLowerCase());
    const id = own ?? scoped(teamId, l.id);
    labelIds.set(l.id, id);
    if (!own) labels.push({ id, data: { ...l.data, id, teamId: l.data.teamId ? teamId : null, parentId: null } });
  }

  /** Uploaded pictures and videos are addressed through the workspace and task they belong to. */
  const links = (text: unknown) => {
    let out = String(text ?? '');
    for (const [from, id] of to.issueIds) {
      out = out.replaceAll(`/workspaces/${pack.workspaceId}/issues/${from}/`, `/workspaces/${to.workspaceId}/issues/${id}/`);
    }
    return out;
  };

  const issues = pack.issues.map((i) => {
    const id = to.issueIds.get(i.id)!;
    const d = i.data;
    const data: Data = {
      ...d, id, teamId, identifier: `${key}-${String(d.number)}`, teamPrivate: team.private === true,
      description: links(d.description),
      statusId: statusIds.get(String(d.statusId)) ?? d.statusId,
      labelIds: list(d.labelIds).flatMap((l) => labelIds.get(l) ?? []),
      parentId: to.issueIds.get(String(d.parentId)) ?? null,
      projectId: null, milestoneId: null, cycleId: null, customFields: {},
      assigneeIds: known(d.assigneeIds), subscriberIds: known(d.subscriberIds),
      creatorId: person(d.creatorId),
      lastActorId: to.actorId, lastVia: 'import', importedBacklog: true, transferredFrom: pack.workspaceId,
    };
    delete data.attachmentUploads;
    delete data.lastAutomation;
    delete data.external;
    const comments = i.comments.map((c) => ({
      id: c.id,
      data: {
        ...c.data, issueId: id, body: links(c.data.body), mentions: known(c.data.mentions), transferred: true,
        ...(c.data.authorName || members.has(String(c.data.authorId)) ? {} : { authorName: pack.people[String(c.data.authorId)] ?? 'Former member' }),
      },
    }));
    const activity = i.activity.map((a) => ({ id: a.id, data: { ...a.data, issueId: id } }));
    // The person accepting uploads the files here, which the rules require.
    const attachments = i.attachments.map((a) => ({ ...a, data: { ...a.data, issueId: id, uploadedBy: to.actorId } as Data }));
    return { id, data, comments, activity, attachments };
  });

  const relations = pack.relations.flatMap((r) => {
    const from = to.issueIds.get(String(r.data.fromIssueId));
    const target = to.issueIds.get(String(r.data.toIssueId));
    if (!from || !target) return [];
    const id = scoped(teamId, r.id);
    return [{ id, data: { ...r.data, id, fromIssueId: from, toIssueId: target, fromTeamId: teamId, toTeamId: teamId, createdBy: to.actorId } }];
  });

  const documents = pack.documents.map((doc) => {
    const id = to.documentIds.get(doc.id)!;
    const data: Data = {
      ...doc.data, id, teamId, projectId: null, restricted: team.private === true,
      parentId: to.documentIds.get(String(doc.data.parentId)) ?? null,
      issueIds: list(doc.data.issueIds).flatMap((i) => to.issueIds.get(i) ?? []),
      content: links(doc.data.content),
      authorId: person(doc.data.authorId), lastEditedBy: to.actorId,
    };
    return { id, data };
  });

  const issueCounter = Math.max(Number(pack.team.data.issueCounter) || 0, ...pack.issues.map((i) => Number(i.data.number) || 0));
  // Workflows and rules arrive switched off: they would run on this PC, so someone here turns them on.
  const document = (id: unknown) => to.documentIds.get(String(id)) ?? null;
  const workflows = (pack.workflows ?? []).map((w) => {
    const id = scoped(teamId, w.id);
    const extra = Object.entries((w.data.extraDocuments ?? {}) as Data);
    const data: Data = {
      ...w.data, id, teamId, teamPrivate: team.private === true, createdBy: to.actorId, updatedAt: to.now,
      enabled: false, allowCommands: false, secretNames: [], sendTo: [], nextRunAt: null, runningSince: null,
      documentId: document(w.data.documentId),
      extraDocuments: Object.fromEntries(extra.flatMap(([name, d]) => (document(d) ? [[name, document(d)]] : []))),
    };
    const runs = w.runs.map((r) => ({
      id: r.id, data: { ...r.data, documentIds: list(r.data.documentIds).flatMap((d) => document(d) ?? []) } as Data,
    }));
    return { id, data, runs };
  });

  const mapped = (ids: unknown, map: Map<string, string>) => list(ids).flatMap((i) => map.get(i) ?? []);
  const viewIds = new Map((pack.views ?? []).map((v) => [v.id, scoped(teamId, v.id)]));
  const filter = (value: unknown) => {
    if (!value) return value;
    const f: Data = { ...(value as Data) };
    if (f.teamIds) f.teamIds = [teamId];
    if (f.statusIds) f.statusIds = mapped(f.statusIds, statusIds);
    if (f.labelIds) f.labelIds = mapped(f.labelIds, labelIds);
    delete f.projectIds;
    delete f.cycleIds;
    return f;
  };
  const views = (pack.views ?? []).map((v) => {
    const id = viewIds.get(v.id)!;
    const data: Data = { ...v.data, id, ownerId: to.actorId, filters: filter(v.data.filters), updatedAt: to.now };
    if (v.data.sourceFilter) data.sourceFilter = filter(v.data.sourceFilter);
    return { id, data };
  });

  // What points at something that did not come along is dropped; a rule left with no meaning is not copied.
  const automations = (pack.automations ?? []).flatMap((a) => {
    const id = scoped(teamId, a.id);
    const trigger = { ...(a.data.trigger as Data) };
    for (const key of ['from', 'to']) {
      const selector = trigger[key] as Data | undefined;
      if (selector?.statusId) trigger[key] = { ...selector, statusId: statusIds.get(String(selector.statusId)) };
    }
    let lost = false;
    const ref = (value: unknown, map: (v: string) => string | undefined) => {
      const out = Array.isArray(value) ? value.flatMap((v) => map(String(v)) ?? []) : map(String(value));
      if (out === undefined || (Array.isArray(out) && !out.length)) lost = true;
      return out;
    };
    const maps: Record<string, (v: string) => string | undefined> = {
      teamId: () => teamId, statusId: (v) => statusIds.get(v), labelIds: (v) => labelIds.get(v),
      assigneeIds: (v) => (members.has(v) ? v : undefined),
    };
    const conditions = ((a.data.conditions ?? []) as Data[]).map((c) => {
      const field = String(c.field);
      if (field === 'projectId') lost = true;
      return c.value !== undefined && Object.hasOwn(maps, field) ? { ...c, value: ref(c.value, maps[field]!) } : c;
    });
    const actions = ((a.data.actions ?? []) as Data[]).flatMap((action): Data[] => {
      if (action.type === 'send_webhook' || action.type === 'set_project') return [];
      if (action.type === 'set_status') return statusIds.has(String(action.statusId)) ? [{ ...action, statusId: statusIds.get(String(action.statusId)) }] : [];
      if (action.type === 'add_label' || action.type === 'remove_label') return labelIds.has(String(action.labelId)) ? [{ ...action, labelId: labelIds.get(String(action.labelId)) }] : [];
      if (action.type === 'assign_user' || action.type === 'unassign_user') return members.has(String(action.userId)) ? [action] : [];
      if (action.type === 'notify_users') { const userIds = known(action.userIds); return userIds.length ? [{ ...action, userIds }] : []; }
      if (action.type === 'start_agent_run') return [{ ...action, deviceId: null }];
      return [action];
    });
    const parsed = automationSchema.safeParse({
      id, name: a.data.name, enabled: false, teamIds: [teamId], trigger, conditions, actions,
      createdBy: to.actorId, createdAt: a.data.createdAt, updatedAt: to.now, runCount: 0, lastRunAt: null,
    });
    return !lost && parsed.success ? [{ id, data: parsed.data as unknown as Data }] : [];
  });

  return { team, issueCounter, statuses, labels, issues, relations, documents, workflows, views, viewIds, automations };
}
