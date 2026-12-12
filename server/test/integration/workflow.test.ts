/** deleteStatus: moves issues (with category + timestamps) to a replacement, then removes the status. */
import { beforeAll, describe, expect, it } from 'vitest';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { createIssue, updateIssue } from '../../src/services/issues.js';
import { deleteStatus, listFields } from '../../src/services/workflow.js';
import { csvExportQuery, exportIssuesCsv } from '../../src/services/workspace-export.js';
import { csvImportBody, importCsv } from '../../src/services/csv-import.js';
import { createTeam, createWorkspace } from '../../src/services/workspaces.js';

let owner: Actor;
let member: Actor;
let ws: string;
let teamId: string;
let otherTeam: string;
const statuses = async (team: string) =>
  (await db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', team).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as { id: string; name: string; category: string });

beforeAll(async () => {
  const s = crypto.randomUUID().slice(0, 8);
  const mk = async (n: string) => { const u = await auth.createUser({ email: `${n}-${s}@example.test`, emailVerified: true }); return { uid: u.uid, email: u.email!, via: 'web' as const }; };
  owner = await mk('wf-owner'); member = await mk('wf-member');
  const created = await createWorkspace(owner, { name: 'Workflow', slug: `wf-${s}`, kind: 'organization' });
  ws = created.workspaceId; teamId = created.teamId;
  otherTeam = (await createTeam(owner, { workspaceId: ws, name: 'Other', key: 'OTH', private: false })).teamId;
  await db.doc(`workspaces/${ws}/members/${member.uid}`).set({
    userId: member.uid, role: 'member', customRoleId: null, displayName: 'M', email: member.email, photoURL: null, joinedAt: Date.now(), teamIds: [teamId], deactivated: false,
  });
});

describe('deleteStatus', () => {
  it('requires workflows.manage and a same-team replacement', async () => {
    const [todo, done] = [(await statuses(teamId)).find((x) => x.name === 'Todo')!, (await statuses(teamId)).find((x) => x.category === 'completed')!];
    const foreign = (await statuses(otherTeam))[0]!;
    await expect(deleteStatus(member, { workspaceId: ws, statusId: todo.id, replacementId: done.id })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(deleteStatus(owner, { workspaceId: ws, statusId: todo.id, replacementId: foreign.id })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(deleteStatus(owner, { workspaceId: ws, statusId: todo.id, replacementId: todo.id })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('moves issues with category and timestamps, then deletes the status', async () => {
    const all = await statuses(teamId);
    const todo = all.find((x) => x.name === 'Todo')!;
    const done = all.find((x) => x.category === 'completed')!;
    const issues = await Promise.all([1, 2, 3].map((i) => createIssue(owner, ws, { teamId, title: `Move ${i}`, statusId: todo.id })));
    const untouched = await createIssue(owner, ws, { teamId: otherTeam, title: 'Elsewhere' });

    await expect(deleteStatus(owner, { workspaceId: ws, statusId: todo.id, replacementId: done.id })).resolves.toEqual({ moved: 3, done: true });
    for (const issue of issues) {
      const d = (await db.doc(`workspaces/${ws}/issues/${issue.id}`).get()).data()!;
      expect(d).toMatchObject({ statusId: done.id, statusCategory: 'completed', lastActorId: owner.uid });
      expect(d.completedAt).toEqual(expect.any(Number));
    }
    expect((await db.doc(`workspaces/${ws}/statuses/${todo.id}`).get()).exists).toBe(false);
    expect((await db.doc(`workspaces/${ws}/issues/${untouched.id}`).get()).get('statusId')).not.toBe(done.id);
    const log = await db.collection(`workspaces/${ws}/auditLogs`).where('action', '==', 'status.deleted').get();
    expect(log.docs[0]?.get('metadata')).toMatchObject({ moved: 3, replacementId: done.id });
  });
});

describe('custom field values via the API path', () => {
  it('validates against definitions and merges per key', async () => {
    await db.doc(`workspaces/${ws}/fields/pts`).set({ id: 'pts', name: 'Points', description: '', type: 'number', options: [], teamIds: [], position: 1, createdAt: 1, updatedAt: 1, archivedAt: null });
    await db.doc(`workspaces/${ws}/fields/sev`).set({ id: 'sev', name: 'Severity', description: '', type: 'select', options: [{ id: 'hi', name: 'High', color: '#ff0000' }], teamIds: [teamId], position: 2, createdAt: 1, updatedAt: 1, archivedAt: null });
    await expect(createIssue(owner, ws, { teamId, title: 'Bad field', customFields: { bogus: 1 } })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(createIssue(owner, ws, { teamId, title: 'Bad type', customFields: { pts: 'many' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(createIssue(owner, ws, { teamId: otherTeam, title: 'Wrong team', customFields: { sev: 'hi' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    const issue = await createIssue(owner, ws, { teamId, title: 'Fielded', customFields: { pts: 3, sev: 'hi' } });
    expect(issue.customFields).toEqual({ pts: 3, sev: 'hi' });
    await updateIssue(owner, ws, issue.id, { customFields: { pts: 5 } });
    expect((await db.doc(`workspaces/${ws}/issues/${issue.id}`).get()).get('customFields')).toEqual({ pts: 5, sev: 'hi' });
    await updateIssue(owner, ws, issue.id, { customFields: { sev: null } });
    expect((await db.doc(`workspaces/${ws}/issues/${issue.id}`).get()).get('customFields')).toEqual({ pts: 5 });
    await expect(updateIssue(owner, ws, issue.id, { customFields: { sev: 'nope' } })).rejects.toMatchObject({ code: 'invalid-argument' });

    await updateIssue(owner, ws, issue.id, { customFields: { sev: 'hi' } });
    const { csv } = await exportIssuesCsv(owner, ws, csvExportQuery.parse({ teamId }));
    const [header, ...rows] = csv.trim().split('\r\n');
    expect(header).toBe('title,description,status,priority,assigneeEmail,labels,dueDate,estimate,Custom: Points,Custom: Severity');
    expect(rows.find((r) => r.startsWith('Fielded,'))).toMatch(/,5,High$/);

    expect((await listFields(member, ws)).map((f) => [f.id, f.type, f.options.length])).toEqual([['pts', 'number', 0], ['sev', 'select', 1]]);

    // Import custom columns: option by name, type errors reported per row, unknown columns warned once.
    const imported = 'title,Custom: Points,Custom: severity,Custom: Nope\r\nImported A,7,HIGH,x\r\nImported B,,,\r\n';
    const dry = await importCsv(owner, ws, 'csv', csvImportBody.parse({ teamId, csv: imported, dryRun: true }));
    expect(dry.errors).toBe(0);
    expect(dry.diagnostics).toEqual([{ row: 1, level: 'warning', code: 'unknownCustomField:Nope' }]);
    const bad = await importCsv(owner, ws, 'csv', csvImportBody.parse({ teamId, csv: 'title,Custom: Points\r\nBad,lots\r\n', dryRun: true }));
    expect(bad.diagnostics.map((d) => d.code)).toEqual([expect.stringMatching(/^invalid:Points: /)]);
    await importCsv(owner, ws, 'csv', csvImportBody.parse({ teamId, csv: imported }), `cf-${crypto.randomUUID()}`);
    const a = (await db.collection(`workspaces/${ws}/issues`).where('title', '==', 'Imported A').limit(1).get()).docs[0]!;
    const b = (await db.collection(`workspaces/${ws}/issues`).where('title', '==', 'Imported B').limit(1).get()).docs[0]!;
    expect(a.get('customFields')).toEqual({ pts: 7, sev: 'hi' });
    expect(b.get('customFields')).toEqual({});
  });
});
