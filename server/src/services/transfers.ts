/**
 * Project transfer between workspaces (packages/domain/src/transfer.ts). The request and the packed project are
 * records under `transfers/`, shared in team mode, so the receiving workspace needs no access to the sending one.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  MAX_TRANSFER_FILE_BYTES, MAX_TRANSFER_ISSUES, MAX_TRANSFER_PACKED, transferAction, unpackProject,
  type PackedRecord, type Transfer, type TransferPack, type TransferTarget,
} from '@brainiac/domain';
import type { Query, QueryDocumentSnapshot } from '@brainiac/localdb/admin';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { bucket } from '../platform/storage.js';

/** What needs the shared (team) store; absent when nobody is signed in to one. */
export interface TransferCloud {
  find(slug: string): Promise<TransferTarget | null>;
  part(transferId: string, index: number): Promise<string | null>;
  sync(): Promise<unknown>;
}
let cloud: TransferCloud | null = null;
export function setTransferCloud(value: TransferCloud | null) { cloud = value; }

const PIECE = 600_000;
const transferRef = (id: string) => db.doc(`transfers/${id}`);
const partRef = (id: string, i: number) => db.doc(`transfers/${id}/parts/${i}`);
const records = (docs: QueryDocumentSnapshot[]): PackedRecord[] => docs.map((d) => ({ id: d.id, data: d.data() }));
const all = async (query: Query) => records((await query.limit(5000).get()).docs);
const canManage = (actor: Actor, workspaceId: string) => authorize(actor, workspaceId, 'teams.manage').then(() => true, () => false);

async function findTarget(workspaceId: string, slug: string): Promise<TransferTarget> {
  const here = (await db.collection('workspaces').where('slug', '==', slug).limit(1).get()).docs[0];
  const target = here
    ? { workspaceId: here.id, name: here.get('name') as string, logoUrl: (here.get('settings')?.logoUrl as string | undefined) ?? null }
    : await cloud?.find(slug);
  if (!target) throw new AppError('not-found', 'No workspace has that URL key. Ask its owner for the key in Settings → General.');
  if (target.workspaceId === workspaceId) throw new AppError('invalid-argument', 'That is this workspace.');
  return target;
}

const filePath = (issuePath: string, id: string, fileName: string) => `${issuePath}/attachments/${id}/${fileName}`;

/** A view or rule made for this project and nothing else goes with it. */
const onlyFor = (teamIds: unknown, teamId: string) => Array.isArray(teamIds) && teamIds.length === 1 && teamIds[0] === teamId;

async function packProject(actorId: string, workspaceId: string, teamId: string): Promise<TransferPack> {
  const base = `workspaces/${workspaceId}`;
  const team = await db.doc(`${base}/teams/${teamId}`).get();
  if (!team.exists || team.get('archivedAt') || team.get('receiving')) throw new AppError('not-found', 'Project not found');
  const found = await db.collection(`${base}/issues`).where('teamId', '==', teamId).limit(MAX_TRANSFER_ISSUES + 1).get();
  if (found.size > MAX_TRANSFER_ISSUES) throw new AppError('resource-exhausted', `A project with more than ${MAX_TRANSFER_ISSUES} tasks cannot be transferred.`);

  let fileBytes = 0;
  const issues: TransferPack['issues'] = [];
  // Drafts belong to their author and stay.
  for (const issue of found.docs.filter((d) => d.get('draft') !== true)) {
    const attachments: TransferPack['issues'][number]['attachments'] = [];
    for (const a of (await issue.ref.collection('attachments').limit(100).get()).docs) {
      if (a.get('state') !== 'ready' || a.get('deleting')) continue;
      fileBytes += Number(a.get('size'));
      if (fileBytes > MAX_TRANSFER_FILE_BYTES) throw new AppError('resource-exhausted', 'The files in this project are too large to transfer (60 MB at most).');
      const [bytes] = await bucket.file(filePath(issue.ref.path, a.id, a.get('fileName') as string)).download().catch(() => {
        throw new AppError('failed-precondition', `The file “${a.get('name') as string}” on ${issue.get('identifier') as string} is not available on this PC, so nothing was sent.`);
      });
      attachments.push({ id: a.id, data: a.data(), contentType: a.get('contentType') as string, bytes: bytes.toString('base64') });
    }
    issues.push({
      id: issue.id, data: issue.data(), attachments,
      comments: await all(issue.ref.collection('comments')),
      activity: await all(issue.ref.collection('activity')),
    });
  }

  const labelIds = new Set(issues.flatMap((i) => (i.data.labelIds as string[] | undefined) ?? []));
  const members = await db.collection(`${base}/members`).limit(1000).get();
  const workflows: NonNullable<TransferPack['workflows']> = [];
  for (const w of (await db.collection(`${base}/workflows`).where('teamId', '==', teamId).limit(100).get()).docs) {
    if (w.get('test') !== 'passed') continue;
    workflows.push({ id: w.id, data: w.data(), runs: records((await w.ref.collection('runs').orderBy('at', 'desc').limit(20).get()).docs) });
  }
  // Other people's private views stay theirs.
  const views = (await all(db.collection(`${base}/views`))).filter((v) => (v.data.shared === true || v.data.ownerId === actorId)
    && (onlyFor((v.data.filters as { teamIds?: unknown } | undefined)?.teamIds, teamId) || onlyFor((v.data.sourceFilter as { teamIds?: unknown } | undefined)?.teamIds, teamId)));
  const automations = (await all(db.collection(`${base}/automations`))).filter((a) => onlyFor(a.data.teamIds, teamId));
  const repos = (await all(db.collection(`${base}/agentRepos`))).filter((r) => (r.data.teamIds as string[] | undefined)?.includes(teamId));

  return {
    version: 1,
    workflows, views, automations, repos,
    workspaceId,
    team: { id: teamId, data: team.data()! },
    statuses: await all(db.collection(`${base}/statuses`).where('teamId', '==', teamId)),
    labels: (await all(db.collection(`${base}/labels`))).filter((l) => labelIds.has(l.id)),
    issues,
    relations: await all(db.collection(`${base}/relations`).where('fromTeamId', '==', teamId)),
    documents: (await all(db.collection(`${base}/documents`).where('teamId', '==', teamId))).filter((d) => !d.data.archivedAt),
    people: Object.fromEntries(members.docs.map((m) => [m.id, m.get('displayName') as string])),
  };
}

async function send(actor: Actor, workspaceId: string, teamId: string, slug: string) {
  const target = await findTarget(workspaceId, slug);
  const open = await db.collection('transfers').where('fromWorkspaceId', '==', workspaceId).limit(200).get();
  if (open.docs.some((d) => d.get('teamId') === teamId && ['pending', 'accepted'].includes(d.get('status') as string) && !d.get('settledAt'))) {
    throw new AppError('already-exists', 'This project already has a transfer request. Cancel it first.');
  }
  const pack = await packProject(actor.uid, workspaceId, teamId);
  const packed = gzipSync(Buffer.from(JSON.stringify(pack))).toString('base64');
  if (packed.length > MAX_TRANSFER_PACKED) throw new AppError('resource-exhausted', 'This project is too large to transfer.');

  const from = await db.doc(`workspaces/${workspaceId}`).get();
  const ref = db.collection('transfers').doc();
  const parts = Math.ceil(packed.length / PIECE);
  const transfer: Transfer = {
    id: ref.id, fromWorkspaceId: workspaceId, fromName: from.get('name') as string,
    fromLogo: (from.get('settings')?.logoUrl as string | undefined) ?? null,
    toWorkspaceId: target.workspaceId, toName: target.name, teamId, projectName: pack.team.data.name as string,
    issueCount: pack.issues.length, fileCount: pack.issues.reduce((n, i) => n + i.attachments.length, 0), parts,
    status: 'uploading', createdBy: actor.uid, createdAt: now(), decidedAt: null, settledAt: null,
  };
  // In this order: the rules let parts be written once the request exists, and it shows once they are all there.
  await ref.create(transfer);
  for (let i = 0; i < parts; i++) await partRef(ref.id, i).set({ data: packed.slice(i * PIECE, (i + 1) * PIECE) });
  await ref.update({ status: 'pending' });
  await cloud?.sync();
  if ((await ref.get()).get('status') !== 'pending') throw new AppError('failed-precondition', 'The shared database refused the request. Its rules may need to be updated.');
  await audit(workspaceId, actor, 'transfer.sent', 'team', teamId, { to: target.workspaceId });
  return { transferId: ref.id };
}

async function removeParts(transfer: Transfer) {
  const batch = db.batch();
  for (let i = 0; i < transfer.parts; i++) batch.delete(partRef(transfer.id, i));
  await batch.commit();
}

/** The sending side, once the other has answered: archive what moved and drop the packed copy. */
async function settle(actor: Actor, transfer: Transfer) {
  if (transfer.settledAt || !['accepted', 'declined', 'cancelled'].includes(transfer.status)) return;
  if (transfer.status === 'accepted') {
    const team = db.doc(`workspaces/${transfer.fromWorkspaceId}/teams/${transfer.teamId}`);
    if ((await team.get()).exists) await team.update({ archivedAt: now(), updatedAt: now() });
    await audit(transfer.fromWorkspaceId, actor, 'transfer.completed', 'team', transfer.teamId, { to: transfer.toWorkspaceId });
  }
  await removeParts(transfer);
  await transferRef(transfer.id).update({ settledAt: now() });
}

async function list(actor: Actor, workspaceId: string) {
  const read = async (field: string) => (await db.collection('transfers').where(field, '==', workspaceId).limit(200).get())
    .docs.map((d) => d.data() as Transfer).sort((a, b) => b.createdAt - a.createdAt);
  for (const t of await read('fromWorkspaceId')) await settle(actor, t);
  return {
    incoming: (await read('toWorkspaceId')).filter((t) => t.status === 'pending'),
    outgoing: (await read('fromWorkspaceId')).filter((t) => t.status !== 'uploading').slice(0, 10),
  };
}

async function readPack(transfer: Transfer): Promise<TransferPack> {
  const pieces: string[] = [];
  for (let i = 0; i < transfer.parts; i++) {
    const piece = ((await partRef(transfer.id, i).get()).get('data') as string | undefined) ?? await cloud?.part(transfer.id, i);
    if (!piece) throw new AppError('failed-precondition', 'The project has not fully arrived yet. Try again in a minute.');
    pieces.push(piece);
  }
  return JSON.parse(gunzipSync(Buffer.from(pieces.join(''), 'base64'), { maxOutputLength: 250 * 1024 * 1024 }).toString()) as TransferPack;
}

/** The old id, unless something else here already has it. */
async function freeIds(collection: string, teamId: string, ids: string[]) {
  const out = new Map<string, string>();
  for (const id of ids) {
    const existing = await db.doc(`${collection}/${id}`).get();
    out.set(id, existing.exists && existing.get('teamId') !== teamId ? `${teamId}-${id}`.slice(0, 128) : id);
  }
  return out;
}

async function receive(actor: Actor, transfer: Transfer) {
  const workspaceId = transfer.toWorkspaceId;
  const base = `workspaces/${workspaceId}`;
  const pack = await readPack(transfer);
  // Named after the request, so trying again after a failure writes over the same records.
  const teamId = `from-${transfer.id}`;
  const teamRef = db.doc(`${base}/teams/${teamId}`);
  const teams = await db.collection(`${base}/teams`).limit(200).get();
  const members = await db.collection(`${base}/members`).limit(1000).get();
  const labels = await db.collection(`${base}/labels`).limit(500).get();
  const out = unpackProject(pack, {
    workspaceId, teamId, actorId: actor.uid, now: now(),
    members: new Set(members.docs.filter((m) => !m.get('deactivated')).map((m) => m.id)),
    labels: labels.docs.filter((l) => !l.get('teamId') && !l.id.startsWith(`${teamId}-`)).map((l) => ({ id: l.id, name: l.get('name') as string })),
    takenKeys: teams.docs.filter((t) => t.id !== teamId).map((t) => t.get('key') as string),
    issueIds: await freeIds(`${base}/issues`, teamId, pack.issues.map((i) => i.id)),
    documentIds: await freeIds(`${base}/documents`, teamId, pack.documents.map((d) => d.id)),
  });

  // Separate commits: in team mode each is uploaded on its own, and the rules look at what is already there.
  // `receiving` is what lets an admin write tasks as they were (their authors, dates and numbers).
  if (!(await teamRef.get()).exists) await teamRef.create({ ...out.team, issueCounter: 0, receiving: true });
  for (const s of out.statuses) await db.doc(`${base}/statuses/${s.id}`).set(s.data);
  for (const l of out.labels) await db.doc(`${base}/labels/${l.id}`).set(l.data);
  for (const issue of out.issues) {
    const ref = db.doc(`${base}/issues/${issue.id}`);
    await ref.set(issue.data);
    for (const c of issue.comments) await ref.collection('comments').doc(c.id).set(c.data);
    for (const a of issue.activity) if (!(await ref.collection('activity').doc(a.id).get()).exists) await ref.collection('activity').doc(a.id).set(a.data);
    for (const a of issue.attachments) {
      const record = ref.collection('attachments').doc(a.id);
      if ((await record.get()).exists) continue;
      const fileName = a.data.fileName as string;
      const generation = await bucket.file(filePath(ref.path, a.id, fileName)).save(Buffer.from(a.bytes, 'base64'), {
        checked: true,
        metadata: {
          contentType: a.contentType, contentDisposition: `attachment; filename="${fileName}"`,
          cacheControl: 'private, no-store', metadata: { brainiacVerifiedType: a.contentType },
        },
      });
      await record.set({ ...a.data, generation });
    }
  }
  for (const r of out.relations) await db.doc(`${base}/relations/${r.id}`).set(r.data);
  for (const d of out.documents) await db.doc(`${base}/documents/${d.id}`).set(d.data);
  for (const w of out.workflows) {
    const ref = db.doc(`${base}/workflows/${w.id}`);
    await ref.set(w.data);
    for (const r of w.runs) await ref.collection('runs').doc(r.id).set(r.data);
  }
  for (const v of out.views) await db.doc(`${base}/views/${v.id}`).set(v.data);
  const generation = Number(members.docs.find((m) => m.id === actor.uid)?.get('membershipGeneration') ?? 0);
  for (const a of out.automations) await db.doc(`${base}/automations/${a.id}`).set({ ...a.data, creatorMembershipGeneration: generation });
  await receiveRepos(actor, base, teamId, pack.repos ?? []);
  await teamRef.update({ issueCounter: out.issueCounter, receiving: false, updatedAt: now() });
  await moveFavorites(actor.uid, transfer, teamId, {
    team: new Map([[pack.team.id, teamId]]),
    issue: new Map(out.issues.map((issue, n) => [pack.issues[n]!.id, issue.id])),
    doc: new Map(out.documents.map((d, n) => [pack.documents[n]!.id, d.id])),
    view: out.viewIds,
  }, new Map(out.issues.map((issue) => [issue.id, String(issue.data.identifier)])));
  return teamId;
}

/** The project keeps its code: the repository already here, or a copy of the one it had. */
async function receiveRepos(actor: Actor, base: string, teamId: string, repos: PackedRecord[]) {
  const here = (await db.collection(`${base}/agentRepos`).limit(200).get()).docs;
  for (const repo of repos) {
    const same = here.find((r) => r.get('repoUrl') === repo.data.repoUrl);
    const teamIds = (same?.get('teamIds') as string[] | undefined) ?? [];
    // One marked for every project already covers this one; adding to it would take it from the others.
    if (same && teamIds.length) await same.ref.update({ teamIds: [...new Set([...teamIds, teamId])], updatedAt: now() });
    else if (!same) {
      const id = `${teamId}-${repo.id}`.slice(0, 128);
      await db.doc(`${base}/agentRepos/${id}`).set({ ...repo.data, id, teamIds: [teamId], createdBy: actor.uid, updatedAt: now() });
    }
  }
}

/** Favorites and recents of the person accepting follow the project; theirs are the only ones on this PC. */
async function moveFavorites(uid: string, transfer: Transfer, teamId: string, ids: Record<string, Map<string, string>>, identifiers: Map<string, string>) {
  for (const list of ['favorites', 'recents']) {
    const mine = await db.collection(`users/${uid}/${list}`).where('workspaceId', '==', transfer.fromWorkspaceId).limit(200).get();
    for (const entry of mine.docs) {
      const kind = entry.get('kind') as string;
      const target = ids[kind === 'docs' ? 'doc' : kind]?.get(entry.get('targetId') as string);
      if (!target) continue;
      const label = String(entry.get('label') ?? '');
      await db.doc(`users/${uid}/${list}/${transfer.toWorkspaceId}_${kind}_${target}`).set({
        ...entry.data(), workspaceId: transfer.toWorkspaceId, targetId: target,
        label: kind === 'issue' ? label.replace(/^\S+/, identifiers.get(target) ?? '$&') : label,
      });
      await entry.ref.delete();
    }
  }
}

const accepting = new Set<string>();

async function answer(actor: Actor, workspaceId: string, transferId: string, action: 'accept' | 'decline' | 'cancel') {
  await cloud?.sync();
  const ref = transferRef(transferId);
  const transfer = (await ref.get()).data() as Transfer | undefined;
  const side = action === 'cancel' ? transfer?.fromWorkspaceId : transfer?.toWorkspaceId;
  if (!transfer || side !== workspaceId) throw new AppError('not-found', 'Request not found');
  if (transfer.status !== 'pending') throw new AppError('failed-precondition', `This request was already ${transfer.status}.`);
  if (accepting.has(transferId)) throw new AppError('failed-precondition', 'This project is being moved right now.');

  let teamId: string | null = null;
  if (action === 'accept') {
    accepting.add(transferId);
    try {
      teamId = await receive(actor, transfer);
    } finally {
      accepting.delete(transferId);
    }
  }
  const status = action === 'accept' ? 'accepted' : action === 'decline' ? 'declined' : 'cancelled';
  await ref.update({ status, decidedAt: now() });
  await audit(workspaceId, actor, `transfer.${status}`, 'team', teamId ?? transfer.teamId, { from: transfer.fromWorkspaceId });
  // When this person runs both workspaces, the other side is finished at once; otherwise the sender's app does it.
  if (await canManage(actor, transfer.fromWorkspaceId)) await settle(actor, { ...transfer, status });
  await cloud?.sync();
  return { teamId };
}

export async function transfers(actor: Actor, raw: unknown) {
  if (actor.token) throw new AppError('permission-denied', 'Tokens cannot transfer projects');
  const input = parse(transferAction, raw);
  await authorize(actor, input.workspaceId, 'teams.manage');
  switch (input.action) {
    case 'find': return findTarget(input.workspaceId, input.slug);
    case 'send': return send(actor, input.workspaceId, input.teamId, input.slug);
    case 'list': return list(actor, input.workspaceId);
    default: return answer(actor, input.workspaceId, input.transferId, input.action);
  }
}
