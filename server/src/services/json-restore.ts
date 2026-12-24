import { LEGACY } from '@brainiac/domain';
import type { DocumentData, DocumentReference, Transaction } from '@brainiac/localdb/admin';
import {
  BACKUP_COLLECTIONS,
  backupAttachment,
  backupRecord,
  backupWorkspace,
  buildSearchTokens,
  DEFAULT_WORKSPACE_SETTINGS,
  formatIdentifier,
  issueImportOrder,
  issueImportOrderPrefix,
  MAX_IMPORT_ROWS,
  slugSchema,
} from '@brainiac/domain';
import { z } from 'zod';
import { db, now } from '../core/admin.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import {
  auditImport,
  CHUNK_BYTES,
  diagnostic,
  importJob,
  IMPORT_WRITES,
  jobState,
  reportFor,
} from './import-job.js';

type Collection = (typeof BACKUP_COLLECTIONS)[number];
type Records = { [K in Collection]: (z.output<(typeof backupRecord)[K]> & { row: number })[] };
type Data = DocumentData;
type Write = { path: string; data: Data };

export const jsonRestoreBody = z.strictObject({
  dryRun: z.boolean().default(false),
  newWorkspace: z.strictObject({ slug: slugSchema }).optional(),
  backup: z.object({
    format: z.enum(['brainiac-workspace', LEGACY.workspaceExport]),
    version: z.literal(1),
    workspace: z.unknown(),
    collections: z.strictObject({
      ...Object.fromEntries(BACKUP_COLLECTIONS.map((name) => [name, z.array(z.unknown()).max(MAX_IMPORT_ROWS)])) as
        Record<Collection, z.ZodArray<z.ZodUnknown>>,
      attachments: z.array(backupAttachment).max(MAX_IMPORT_ROWS).optional(),
    }),
  }),
});

async function authorizeRestore(
  actor: Actor,
  workspaceId: string,
  tx?: Transaction,
) {
  const ctx = await authorize(actor, workspaceId, 'import.run', tx);
  if (ctx.role !== 'admin' && ctx.role !== 'owner')
    throw new AppError('permission-denied', 'Workspace admin access is required');
  return ctx;
}

async function assertEmpty(
  root: DocumentReference,
  tx?: Transaction,
) {
  const existing = [
    'teams',
    'statuses',
    'labels',
    'projects',
    'cycles',
    'issues',
    'relations',
    'documents',
    'views',
    'fields',
    'templates',
    'initiatives',
    'automations',
    'webhooks',
    'integrations',
    'intakeForms',
  ];
  const contents = await Promise.all(
    existing.map((collection) => {
      const query = root.collection(collection).limit(1);
      return tx ? tx.get(query) : query.get();
    }),
  );
  if (contents.some((snapshot) => !snapshot.empty)) {
    throw new AppError(
      'failed-precondition',
      'Restore requires an empty destination. Use newWorkspace for a fresh workspace.',
    );
  }
}

function decodeRecords(
  input: z.output<typeof jsonRestoreBody>,
  report: ReturnType<typeof reportFor>,
) {
  const records = {} as Records;
  let row = 0;
  const decode = <K extends Collection>(collection: K) => {
    const keys = new Set<string>();
    const decoded: (Data & { row: number })[] = [];
    for (const item of input.backup.collections[collection]) {
      row++;
      const record = backupRecord[collection].safeParse(item);
      if (!record.success) {
        for (const error of record.error.issues) {
          diagnostic(
            report,
            row,
            'error',
            `invalid:${collection}.${String(error.path[0] ?? 'record')}`,
          );
        }
        continue;
      }
      const value = record.data;
      if (/^__.*__$/.test(value.id)) {
        diagnostic(report, row, 'error', `invalid:${collection}.id`);
        continue;
      }
      const key =
        'parentId' in value && (collection === 'comments' || collection === 'milestones')
          ? `${value.parentId}/${value.id}`
          : value.id;
      if (keys.has(key)) diagnostic(report, row, 'error', `duplicate:${collection}`);
      keys.add(key);
      decoded.push({ ...value, row });
    }
    // The decoder for this collection supplies the corresponding record shape.
    records[collection] = decoded as Records[K];
  };
  BACKUP_COLLECTIONS.forEach(decode);
  return records;
}

function planRestore(
  records: Records,
  actor: Actor,
  members: ReadonlySet<string>,
  report: ReturnType<typeof reportFor>,
) {
  const byId = <T extends { id: string }>(items: T[]) =>
    new Map(items.map((item) => [item.id, item]));
  const teams = byId(records.teams);
  const statuses = byId(records.statuses);
  const labels = byId(records.labels);
  const projects = byId(records.projects);
  const cycles = byId(records.cycles);
  const issues = byId(records.issues);
  const documents = byId(records.documents);
  const milestones = new Set(records.milestones.map((item) => `${item.parentId}/${item.id}`));
  const knownMembers = new Set(
    records.members
      .filter(
        (member) => member.id === member.userId && !member.deactivated && members.has(member.id),
      )
      .map((member) => member.id),
  );
  knownMembers.add(actor.uid);
  const teamKeys = new Set<string>();
  const numbers = new Set<string>();
  const cycleNumbers = new Set<string>();
  const writes: Write[] = [];
  const add = (collection: string, { row: _, ...data }: Data & { row: number }) => {
    writes.push({ path: `${collection}/${data.id}`, data });
  };
  const error = (row: number, code: string) => diagnostic(report, row, 'error', code);
  const warn = (row: number, code: string) => diagnostic(report, row, 'warning', code);
  const people = (values: string[]) => values.filter((id) => knownMembers.has(id));
  const historicalUser = (uid: string) => (knownMembers.has(uid) ? uid : actor.uid);
  const optionalRef = <T>(
    row: number,
    id: string | null,
    registry: Map<string, T>,
    code: string,
  ) => {
    if (!id || registry.has(id)) return id;
    warn(row, code);
    return null;
  };

  if (records.teams.length > 200) error(0, 'tooManyTeams');
  if (records.members.length > 1_000) error(0, 'tooManyMembers');
  for (const member of records.members) {
    if (!knownMembers.has(member.id)) warn(member.row, 'membershipNotRestored');
  }
  for (const team of records.teams) {
    if (teamKeys.has(team.key)) error(team.row, 'duplicateTeamKey');
    teamKeys.add(team.key);
    // Workspace membership and team enrollment are managed in the destination.
    add('teams', { ...team, memberIds: [] });
  }
  for (const status of records.statuses) {
    if (!teams.has(status.teamId)) error(status.row, 'unknownStatusTeam');
    add('statuses', status);
  }
  for (const label of records.labels) {
    if (label.teamId && !teams.has(label.teamId)) error(label.row, 'unknownLabelTeam');
    add('labels', {
      ...label,
      parentId: optionalRef(label.row, label.parentId, labels, 'unknownParentLabel'),
    });
  }
  for (const project of records.projects) {
    add('projects', {
      ...project,
      memberIds: people(project.memberIds),
      leadId: knownMembers.has(project.leadId ?? '') ? project.leadId : null,
      teamIds: project.teamIds.filter((id) => teams.has(id)),
      issueCount: 0,
      completedIssueCount: 0,
    });
  }
  for (const { parentId, ...milestone } of records.milestones) {
    if (!projects.has(parentId) || (milestone.projectId && milestone.projectId !== parentId)) {
      error(milestone.row, 'invalidMilestoneProject');
    }
    add(`projects/${parentId}/milestones`, { ...milestone, projectId: parentId });
  }
  for (const cycle of records.cycles) {
    const key = `${cycle.teamId}/${cycle.number}`;
    if (!teams.has(cycle.teamId) || cycleNumbers.has(key))
      error(cycle.row, 'invalidCycleTeamOrNumber');
    cycleNumbers.add(key);
    add('cycles', cycle);
  }
  const compactTeams = new Set(
    records.issues.filter((issue) => issue.sortOrder.length > 64).map((issue) => issue.teamId),
  );
  const compacted = new Map<string, string>();
  if (compactTeams.size) {
    const ordered = records.issues
      .filter((issue) => compactTeams.has(issue.teamId))
      .sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : 0));
    const prefix = issueImportOrderPrefix(null);
    ordered.forEach((issue, index) => compacted.set(issue.id, issueImportOrder(prefix, index)));
  }
  for (const issue of records.issues) {
    const team = teams.get(issue.teamId);
    const status = statuses.get(issue.statusId);
    const numberKey = `${issue.teamId}/${issue.number}`;
    if (!team || issue.number > team.issueCounter || numbers.has(numberKey)) {
      error(issue.row, 'invalidIssueTeamOrNumber');
      continue;
    }
    if (!status || status.teamId !== issue.teamId) {
      error(issue.row, 'invalidIssueStatus');
      continue;
    }
    numbers.add(numberKey);
    const identifier = formatIdentifier(team.key, issue.number);
    const assigneeIds = people(issue.assigneeIds);
    if (assigneeIds.length < issue.assigneeIds.length) warn(issue.row, 'unknownAssignee');
    const projectId = optionalRef(issue.row, issue.projectId, projects, 'unknownIssueProject');
    const parentId = optionalRef(issue.row, issue.parentId, issues, 'unknownIssueParent');
    if (parentId === issue.id || (parentId && issues.get(parentId)?.teamId !== issue.teamId)) {
      error(issue.row, 'invalidIssueParent');
    }
    const cycleId =
      issue.cycleId && cycles.get(issue.cycleId)?.teamId === issue.teamId ? issue.cycleId : null;
    const milestoneId =
      issue.milestoneId && milestones.has(`${projectId}/${issue.milestoneId}`)
        ? issue.milestoneId
        : null;
    if (cycleId !== issue.cycleId) warn(issue.row, 'unknownIssueCycle');
    if (milestoneId !== issue.milestoneId) warn(issue.row, 'unknownIssueMilestone');
    const labelIds = issue.labelIds.filter((id) => labels.has(id));
    if (labelIds.length < issue.labelIds.length) warn(issue.row, 'unknownIssueLabel');
    add('issues', {
      ...issue,
      identifier,
      teamPrivate: team.private,
      statusCategory: status.category,
      sortOrder: compacted.get(issue.id) ?? issue.sortOrder,
      assigneeIds,
      labelIds,
      projectId,
      parentId,
      cycleId,
      milestoneId,
      subscriberIds: people(issue.subscriberIds),
      creatorId: historicalUser(issue.creatorId),
      lastActorId: actor.uid,
      lastVia: 'import',
      searchTokens: buildSearchTokens(issue.title, identifier),
    });
  }
  for (const { parentId, ...comment } of records.comments) {
    if (!issues.has(parentId) || (comment.issueId && comment.issueId !== parentId))
      error(comment.row, 'invalidCommentIssue');
    add(`issues/${parentId}/comments`, {
      ...comment,
      issueId: parentId,
      authorId: historicalUser(comment.authorId),
      mentions: people(comment.mentions),
      reactions: Object.fromEntries(
        Object.entries(comment.reactions).map(([emoji, users]) => [emoji, people(users)]),
      ),
      via: 'import',
    });
  }
  for (const relation of records.relations) {
    const from = issues.get(relation.fromIssueId);
    const to = issues.get(relation.toIssueId);
    if (!from || !to || from === to) {
      error(relation.row, 'invalidRelationEndpoints');
      continue;
    }
    add('relations', {
      ...relation,
      fromTeamId: from.teamId,
      toTeamId: to.teamId,
      createdBy: historicalUser(relation.createdBy),
    });
  }
  const checked = new Set<string>();
  for (const document of records.documents) {
    if (Buffer.byteLength(document.content) > 950_000) error(document.row, 'documentTooLarge');
    if (document.projectId && !projects.has(document.projectId))
      error(document.row, 'unknownDocumentProject');
    if (document.issueIds.some((id) => !issues.has(id)))
      error(document.row, 'unknownDocumentIssue');
    const visited = new Set<string>();
    let current: typeof document | undefined = document;
    while (current && !checked.has(current.id)) {
      if (visited.has(current.id)) {
        error(document.row, 'documentParentCycle');
        break;
      }
      visited.add(current.id);
      const parent: typeof document | undefined = current.parentId
        ? documents.get(current.parentId)
        : undefined;
      if (current.parentId && (!parent || parent.projectId !== current.projectId || (parent.teamId ?? null) !== (current.teamId ?? null))) {
        error(current.row, 'invalidDocumentParent');
        break;
      }
      current = parent;
    }
    for (const id of visited) checked.add(id);
    add('documents', {
      ...document,
      restricted: (!!document.projectId && projects.get(document.projectId)?.private === true)
        || (!!document.teamId && teams.get(document.teamId)?.private !== false),
      authorId: historicalUser(document.authorId),
      lastEditedBy: historicalUser(document.lastEditedBy),
      searchTokens: buildSearchTokens(document.title, document.content),
    });
  }
  for (const view of records.views)
    add('views', { ...view, ownerId: historicalUser(view.ownerId) });
  return writes;
}

export async function restoreJson(
  actor: Actor,
  workspaceId: string,
  input: z.output<typeof jsonRestoreBody>,
  key?: string,
) {
  await authorizeRestore(actor, workspaceId);
  if (input.newWorkspace && actor.token)
    throw new AppError('permission-denied', 'Creating a workspace requires signing in to the app');
  const rowCount = BACKUP_COLLECTIONS.reduce(
    (sum, collection) => sum + input.backup.collections[collection].length,
    input.backup.collections.attachments?.length ?? 0,
  );
  if (rowCount > MAX_IMPORT_ROWS)
    throw new AppError('resource-exhausted', 'JSON restore exceeds 5,000 records');
  const job = importJob(actor, workspaceId, 'json', key ?? '', input);
  const prior = input.dryRun ? undefined : jobState(await job.ref.get(), job.fingerprint);
  if (prior?.result) return prior.result;
  const report = reportFor(input.dryRun, rowCount);
  const workspace = backupWorkspace.safeParse(input.backup.workspace);
  if (!workspace.success) {
    for (const error of workspace.error.issues)
      diagnostic(report, 0, 'error', `invalid:workspace.${error.path.join('.')}`);
  }
  const records = decodeRecords(input, report);
  if (!workspace.success || report.errors) return report;
  const destination =
    prior?.destination ?? (input.newWorkspace ? db.collection('workspaces').doc().id : workspaceId);
  const root = db.collection('workspaces').doc(destination);
  const lock = root.collection('_server').doc('restore');
  const existing = input.newWorkspace ? null : await root.get();
  if (existing && !existing.exists) throw new AppError('not-found', 'Workspace not found');
  const memberDocs = input.newWorkspace
    ? null
    : await root.collection('members').limit(1_001).get();
  if (memberDocs && memberDocs.size > 1_000)
    throw new AppError('resource-exhausted', 'Destination has too many members');
  const members = new Set(
    memberDocs?.docs.filter((member) => !member.get('deactivated')).map((member) => member.id),
  );
  const writes = planRestore(records, actor, members, report);
  if (report.errors) return report;

  const slug = input.newWorkspace
    ? db.doc(`_server/slugs/workspaces/${input.newWorkspace.slug}`)
    : null;
  const membershipIndex = db.collection(`users/${actor.uid}/memberships`);
  if (input.dryRun) {
    if (slug) {
      if ((await slug.get()).exists)
        throw new AppError('already-exists', 'That workspace URL is already taken');
      if ((await membershipIndex.limit(20).get()).size >= 20)
        throw new AppError('resource-exhausted', 'Workspace limit reached');
    } else {
      await assertEmpty(root);
    }
    return report;
  }

  // Claim both the job and destination before writing content. A new workspace is published only
  // after all chunks commit, so members cannot encounter a partially restored workspace.
  const claimed = await db.runTransaction(async (tx) => {
    await authorizeRestore(actor, workspaceId, tx);
    const state = jobState(await tx.get(job.ref), job.fingerprint);
    if (state.destination) return state;
    if (slug) {
      if ((await tx.get(slug)).exists)
        throw new AppError('already-exists', 'That workspace URL is already taken');
      const slots = await tx.get(membershipIndex.limit(20));
      if (slots.size >= 20) throw new AppError('resource-exhausted', 'Workspace limit reached');
      tx.create(slug, { workspaceId: destination });
    } else {
      if ((await tx.get(lock)).exists)
        throw new AppError('failed-precondition', 'A restore has already claimed the destination');
      await assertEmpty(root, tx);
      tx.create(lock, { jobId: job.ref.id, startedAt: now() });
    }
    tx.create(job.ref, { fingerprint: job.fingerprint, destination, offset: 0 });
    return { offset: 0, destination, result: undefined };
  });
  if (claimed.result) return claimed.result;
  const target = db.collection('workspaces').doc(claimed.destination!);

  while (true) {
    const result = await db.runTransaction(async (tx) => {
      const current = await authorizeRestore(actor, workspaceId, tx);
      const state = jobState(await tx.get(job.ref), job.fingerprint);
      if (state.result) return state.result;
      let end = state.offset;
      let bytes = 0;
      for (const write of writes.slice(state.offset, state.offset + IMPORT_WRITES - 5)) {
        bytes += Buffer.byteLength(JSON.stringify(write)) + 1_024;
        if (bytes > CHUNK_BYTES) break;
        end++;
      }
      const done = end === writes.length;
      const existingTarget = done && !slug ? await tx.get(target) : null;
      for (const write of writes.slice(state.offset, end))
        tx.create(db.doc(`${target.path}/${write.path}`), write.data);

      if (done) {
        const settings = { ...DEFAULT_WORKSPACE_SETTINGS, ...workspace.data.settings };
        const joinSettings = existingTarget?.get('settings') ?? DEFAULT_WORKSPACE_SETTINGS;
        Object.assign(settings, {
          joinPolicy: joinSettings.joinPolicy ?? DEFAULT_WORKSPACE_SETTINGS.joinPolicy,
          allowedDomains: joinSettings.allowedDomains ?? [],
          defaultRole: joinSettings.defaultRole ?? DEFAULT_WORKSPACE_SETTINGS.defaultRole,
        });
        const t = now();
        if (slug && input.newWorkspace) {
          tx.create(target, {
            ...workspace.data,
            id: target.id,
            slug: input.newWorkspace.slug,
            ownerId: actor.uid,
            settings,
            createdAt: t,
            updatedAt: t,
          });
          tx.create(target.collection('members').doc(actor.uid), {
            userId: actor.uid,
            role: 'owner',
            displayName: current.member.displayName,
            email: current.member.email,
            photoURL: current.member.photoURL ?? null,
            customRoleId: null,
            deactivated: false,
            teamIds: [],
            joinedAt: t,
            membershipGeneration: 1,
          });
          tx.create(membershipIndex.doc(target.id), {
            workspaceId: target.id,
            name: workspace.data.name,
            role: 'owner',
            joinedAt: t,
          });
        } else {
          tx.update(target, { settings, updatedAt: t });
        }
      }
      const progress = { ...report, workspaceId: target.id, imported: end };
      auditImport(tx, target, actor, 'json', { imported: end - state.offset, offset: end, done });
      tx.update(job.ref, { offset: end, ...(done ? { result: progress } : {}) });
      return done ? progress : null;
    });
    if (result) return result;
  }
}
