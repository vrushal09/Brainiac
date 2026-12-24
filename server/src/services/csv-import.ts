import type { DocumentReference, DocumentSnapshot } from '@brainiac/localdb/admin';
import {
  applyCustomValues,
  createIssueInput,
  customValueFromText,
  fieldForHeader,
  MAX_CUSTOM_FIELDS,
  type CustomFieldDef,
  CsvError,
  idSchema,
  ISSUE_CSV_FIELDS,
  isRole,
  keyBetween,
  memberCanSeeTeam,
  issueImportOrder,
  issueImportOrderPrefix,
  mapIssueCsv,
  type CsvFormat,
  type IssueCsvValues,
  type WorkflowStatus,
} from '@brainiac/domain';
import { z } from 'zod';
import { db, now } from '../core/admin.js';
import { assertCanSeeTeam, authorize, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import {
  auditImport,
  CHUNK_BYTES,
  diagnostic,
  hash,
  importJob,
  IMPORT_WRITES,
  jobState,
  MAX_IMPORT_BYTES,
  reportFor,
} from './import-job.js';
import { newIssueRecord } from './issues.js';

export const csvImportBody = z.strictObject({
  teamId: idSchema,
  csv: z.string().max(MAX_IMPORT_BYTES),
  mapping: z.partialRecord(z.enum(ISSUE_CSV_FIELDS), z.string().trim().min(1).max(200)).optional(),
  escapedFormulas: z.boolean().default(false),
  dryRun: z.boolean().default(false),
});

const normalized = (name: string) => name.trim().toLowerCase();
const mayCreateLabels = (ctx: WorkspaceContext) =>
  (ctx.role === 'admin' || ctx.role === 'owner') && ctx.permissions.has('labels.manage');
const labelId = (name: string) => `import_${hash(normalized(name))}`;

function checkTeam(ctx: WorkspaceContext, team: DocumentSnapshot) {
  if (!team.exists || team.get('archivedAt')) throw new AppError('not-found', 'Team not found');
  assertCanSeeTeam(ctx, team.id, team.get('private') === true);
  if (ctx.role === 'guest' && !ctx.member.teamIds.includes(team.id)) {
    throw new AppError('permission-denied', 'Guests can only import into their teams');
  }
}

function canAssign(
  member: DocumentSnapshot,
  team: DocumentSnapshot,
) {
  const role: unknown = member.get('role');
  return (
    isRole(role) &&
    memberCanSeeTeam(
      {
        role,
        deactivated: member.get('deactivated'),
        teamIds: member.get('teamIds'),
      },
      team.id,
      team.get('private') === true,
    )
  );
}

export async function importCsv(
  actor: Actor,
  workspaceId: string,
  format: CsvFormat,
  input: z.output<typeof csvImportBody>,
  key?: string,
) {
  const ctx = await authorize(actor, workspaceId, 'issues.create');
  const root = db.collection('workspaces').doc(workspaceId);
  const teamRef = root.collection('teams').doc(input.teamId);
  const targetTeam = await teamRef.get();
  checkTeam(ctx, targetTeam);
  const job = importJob(actor, workspaceId, format, key ?? '', input);
  if (!input.dryRun) {
    const saved = jobState(await job.ref.get(), job.fingerprint).result;
    if (saved) return saved;
  }

  let parsed;
  try {
    parsed = mapIssueCsv(input.csv, format, input.mapping, input.escapedFormulas);
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    const report = reportFor(input.dryRun, 0);
    diagnostic(report, error.row, 'error', error.message);
    return report;
  }
  const [statusDocs, memberDocs, labelDocs, fieldDocs] = await Promise.all([
    root.collection('statuses').where('teamId', '==', input.teamId).limit(51).get(),
    root.collection('members').limit(1_001).get(),
    root.collection('labels').limit(5_001).get(),
    root.collection('fields').limit(MAX_CUSTOM_FIELDS * 4).get(),
  ]);
  const fieldDefs = fieldDocs.docs.map((d) => ({ ...d.data(), id: d.id }) as CustomFieldDef);
  if (statusDocs.size > 50 || memberDocs.size > 1_000 || labelDocs.size > 5_000) {
    throw new AppError('resource-exhausted', 'Team import metadata exceeds its lookup limit');
  }
  const statuses = statusDocs.docs
    .map((doc) => ({ ...doc.data(), id: doc.id }) as WorkflowStatus)
    .sort((a, b) => a.position - b.position);
  const defaultStatus =
    statuses.find((s) => s.category === 'unstarted') ??
    statuses.find((s) => s.category === 'backlog') ??
    statuses[0];
  const emails = new Map<string, string | null>();
  for (const member of memberDocs.docs) {
    if (canAssign(member, targetTeam) && member.get('email')) {
      const email = normalized(member.get('email'));
      emails.set(email, emails.has(email) ? null : member.id);
    }
  }
  const labels = new Map<string, string>();
  for (const label of labelDocs.docs) {
    if (![null, input.teamId].includes(label.get('teamId'))) continue;
    const name = normalized(label.get('name'));
    if (!labels.has(name) || label.get('teamId') === input.teamId) labels.set(name, label.id);
  }

  const report = reportFor(input.dryRun, parsed.length);
  // Custom columns: resolve each header once; unknown or out-of-scope fields are skipped with one warning.
  const firstValues = parsed.find((r) => 'values' in r);
  const customDefs = new Map<string, CustomFieldDef>();
  for (const header of Object.keys(firstValues && 'values' in firstValues ? firstValues.values.custom : {})) {
    const def = fieldForHeader(fieldDefs.filter((d) => !d.archivedAt && (d.teamIds.length === 0 || d.teamIds.includes(input.teamId))), header);
    if (def) customDefs.set(header, def);
    else diagnostic(report, 1, 'warning', `unknownCustomField:${header.slice(0, 60)}`);
  }
  const rows = parsed.flatMap((row) => {
    if ('errors' in row) {
      for (const field of row.errors) diagnostic(report, row.row, 'error', `invalid:${field}`);
      return [];
    }
    const { values } = row;
    const status = values.status
      ? statuses.find((s) => normalized(s.name) === normalized(values.status))
      : defaultStatus;
    if (!status) {
      diagnostic(report, row.row, 'error', 'unknownStatus');
      return [];
    }
    const assigneeIds = [
      ...new Set(
        values.assigneeEmails.flatMap((email) => {
          const id = emails.get(normalized(email));
          if (!id) diagnostic(report, row.row, 'warning', 'unknownAssignee');
          return id ?? [];
        }),
      ),
    ];
    const rowLabels = new Map<string, string>();
    for (const label of values.labels) {
      const existing = labels.get(normalized(label));
      if (!existing && !mayCreateLabels(ctx))
        diagnostic(report, row.row, 'warning', 'labelSkipped');
      else rowLabels.set(existing ?? labelId(label), label);
    }
    const patch: Record<string, unknown> = {};
    for (const [header, def] of customDefs) patch[def.id] = customValueFromText(def, values.custom[header] ?? '');
    const custom = applyCustomValues([...customDefs.values()], input.teamId, {}, patch);
    if (!custom.ok) {
      diagnostic(report, row.row, 'error', `invalid:${custom.error.slice(0, 120)}`);
      return [];
    }
    return [{ row: row.row, values, statusId: status.id, assigneeIds, labels: rowLabels, customFields: custom.value }];
  });
  if (input.dryRun || report.errors) return report;

  const issueInput = (
    values: IssueCsvValues,
    statusId: string,
    assigneeIds: string[],
    labelIds: string[],
    customFields: Record<string, string | number | boolean | null>,
  ) =>
    createIssueInput.parse({
      teamId: input.teamId,
      title: values.title,
      description: values.description,
      statusId,
      priority: values.priority,
      assigneeIds,
      labelIds,
      dueDate: values.dueDate,
      estimate: values.estimate,
      customFields,
    });

  while (true) {
    const result = await db.runTransaction(async (tx) => {
      const current = await authorize(actor, workspaceId, 'issues.create', tx);
      const jobSnap = await tx.get(job.ref);
      const state = jobState(jobSnap, job.fingerprint);
      if (state.result) return state.result;
      const team = await tx.get(teamRef);
      checkTeam(current, team);
      const chunk = [];
      const refs = new Map<string, DocumentReference>();
      const desiredLabels = new Map<string, string>();
      let bytes = 0;
      for (const row of rows.slice(state.offset)) {
        const rowBytes = Buffer.byteLength(JSON.stringify(row.values)) + 6_000;
        // Reserve writes for the team counter, checkpoint and audit.
        if (
          chunk.length + desiredLabels.size + row.labels.size + 4 > IMPORT_WRITES ||
          bytes + rowBytes > CHUNK_BYTES
        )
          break;
        chunk.push(row);
        bytes += rowBytes;
        refs.set(`status:${row.statusId}`, root.collection('statuses').doc(row.statusId));
        for (const id of row.assigneeIds)
          refs.set(`member:${id}`, root.collection('members').doc(id));
        for (const [id, name] of row.labels) {
          refs.set(`label:${id}`, root.collection('labels').doc(id));
          desiredLabels.set(id, name);
        }
      }
      const snapshots = refs.size ? await tx.getAll(...refs.values()) : [];
      const lookup = new Map([...refs.keys()].map((id, index) => [id, snapshots[index]!]));
      const savedPrefix = jobSnap.get('orderPrefix') as string | undefined;
      const last =
        chunk.length && !savedPrefix
          ? await tx.get(
              root
                .collection('issues')
                .where('teamId', '==', input.teamId)
                .orderBy('sortOrder', 'desc')
                .limit(1),
            )
          : null;
      // Recheck lookups while holding the team counter in the same transaction.
      for (const row of chunk) {
        const status = lookup.get(`status:${row.statusId}`)!;
        if (!status.exists || status.get('teamId') !== input.teamId) {
          throw new AppError('failed-precondition', 'Team workflow changed during import');
        }
      }
      for (const [id, name] of desiredLabels) {
        const label = lookup.get(`label:${id}`)!;
        if (
          label.exists &&
          (![null, input.teamId].includes(label.get('teamId')) ||
            normalized(label.get('name')) !== normalized(name))
        ) {
          throw new AppError('failed-precondition', 'Labels changed during import');
        }
        if (!label.exists && (!mayCreateLabels(current) || id !== labelId(name))) {
          throw new AppError('failed-precondition', 'Label access changed during import');
        }
      }
      let orderPrefix =
        savedPrefix ?? issueImportOrderPrefix(last?.docs[0]?.get('sortOrder') ?? null);
      if (issueImportOrder(orderPrefix, state.offset).length > 64) {
        // Older seeded workspaces can have a long tail. Find a short range before the first issue.
        const first = await tx.get(
          root
            .collection('issues')
            .where('teamId', '==', input.teamId)
            .orderBy('sortOrder')
            .limit(1),
        );
        const upper: string = first.docs[0]!.get('sortOrder');
        orderPrefix = keyBetween(null, upper) + '1';
        const lastImportOrder = issueImportOrder(orderPrefix, rows.length);
        if (lastImportOrder.length > 64 || lastImportOrder >= upper) {
          throw new AppError(
            'failed-precondition',
            'Team manual order has reached its key length limit',
          );
        }
      }
      const counter: number = team.get('issueCounter');
      if (
        !Number.isSafeInteger(counter) ||
        counter < 0 ||
        !Number.isSafeInteger(counter + chunk.length)
      ) {
        throw new AppError('failed-precondition', 'Team issue counter is invalid or exhausted');
      }
      const progress = structuredClone(
        (jobSnap.get('progress') as typeof report | undefined) ?? report,
      );
      for (const [id, name] of desiredLabels) {
        if (!lookup.get(`label:${id}`)!.exists) {
          tx.create(root.collection('labels').doc(id), {
            id,
            name,
            color: '#FD5F8E',
            teamId: null,
            parentId: null,
            createdAt: now(),
          });
        }
      }
      chunk.forEach((row, index) => {
        const status = lookup.get(`status:${row.statusId}`)!;
        const assigneeIds = row.assigneeIds.filter((id) => {
          const assignee = lookup.get(`member:${id}`)!;
          return canAssign(assignee, team);
        });
        if (assigneeIds.length !== row.assigneeIds.length)
          diagnostic(progress, row.row, 'warning', 'unknownAssignee');
        const issueRef = root.collection('issues').doc();
        tx.create(
          issueRef,
          newIssueRecord(
            issueRef.id,
            actor,
            issueInput(row.values, status.id, assigneeIds, [...row.labels.keys()], row.customFields),
            { key: team.get('key'), private: team.get('private') === true },
            counter + index + 1,
            { ...status.data(), id: status.id } as WorkflowStatus,
            issueImportOrder(orderPrefix, state.offset + index),
            'import',
          ),
        );
      });
      if (chunk.length) tx.update(teamRef, { issueCounter: counter + chunk.length });
      const offset = state.offset + chunk.length;
      const done = offset === rows.length;
      if (chunk.length || done)
        auditImport(tx, root, actor, format, { imported: chunk.length, offset, done });
      progress.imported = offset;
      tx.set(job.ref, {
        fingerprint: job.fingerprint,
        offset,
        orderPrefix,
        ...(done ? { result: progress } : { progress }),
      });
      return done ? progress : null;
    });
    if (result) return result;
  }
}
