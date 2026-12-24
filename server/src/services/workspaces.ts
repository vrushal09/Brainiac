import type { DocumentReference, DocumentSnapshot, Timestamp } from '@brainiac/localdb/admin';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PROJECT_ACCESS, type ProjectAccess, canAssignRole,
  createInviteInput,
  createWorkspaceInput,
  setTeamMemberInput,
  DEFAULT_LABELS,
  DEFAULT_STATUSES, workspaceStatuses, type WorkflowStatus,
  DEFAULT_WORKSPACE_SETTINGS,
  idSchema,
  roleSchema,
  SCHEMA_VERSION,
  teamKeySchema,
  TOKEN_SCOPES,
  type Role,
  type TokenScope,
} from '@brainiac/domain';
import type { UserRecord } from '../platform/auth.js';
import { FieldPath, FieldValue, type Transaction, type WriteBatch } from '@brainiac/localdb/admin';
import { z } from 'zod';
import { auth, db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, loadWorkspaceContext, type Actor, type ServerMember } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { readProjects, writeProjectAccess } from './project-access.js';

const MAX_WORKSPACES_PER_USER = 20;

function seedTeam(batch: WriteBatch, workspaceId: string, teamId: string, key: string, name: string, priv: boolean, memberIds: string[],
  statuses: Omit<WorkflowStatus, 'id' | 'teamId'>[] = DEFAULT_STATUSES) {
  const t = now();
  const wsRef = db.collection('workspaces').doc(workspaceId);
  batch.set(wsRef.collection('teams').doc(teamId), {
    id: teamId,
    key,
    name,
    description: '',
    color: '#FD5F8E',
    icon: null,
    private: priv,
    issueCounter: 0,
    cyclesEnabled: false,
    cycleDurationWeeks: 2,
    memberIds: priv ? memberIds : [],
    createdAt: t,
    updatedAt: t,
    archivedAt: null,
  });
  for (const s of statuses) {
    const ref = wsRef.collection('statuses').doc();
    batch.set(ref, { ...s, id: ref.id, teamId });
  }
}

function memberRecord(u: UserRecord, role: Role, teamIds: string[]): ServerMember {
  return {
    userId: u.uid,
    role,
    customRoleId: null,
    displayName: u.displayName ?? u.email?.split('@')[0] ?? 'User',
    email: (u.email ?? '').toLowerCase(),
    photoURL: u.photoURL ?? null,
    joinedAt: now(),
    teamIds,
    deactivated: false,
    membershipGeneration: 1,
  };
}

function addMembership(batch: WriteBatch, uid: string, workspaceId: string, name: string, role: Role) {
  batch.set(db.doc(`users/${uid}/memberships/${workspaceId}`), { workspaceId, name, role, joinedAt: now() });
}

export async function createWorkspace(actor: Actor, raw: unknown) {
  if (actor.token) throw new AppError('permission-denied', 'Tokens cannot create workspaces');
  const input = parse(createWorkspaceInput, raw);
  const existing = await db.collection(`users/${actor.uid}/memberships`).limit(MAX_WORKSPACES_PER_USER + 1).get();
  if (existing.size >= MAX_WORKSPACES_PER_USER) throw new AppError('resource-exhausted', 'Workspace limit reached');

  const slugRef = db.doc(`_server/slugs/workspaces/${input.slug}`);
  const wsRef = db.collection('workspaces').doc();
  const teamId = db.collection('_').doc().id;
  const member = memberRecord(await auth.getUser(actor.uid), 'owner', [teamId]);

  await db.runTransaction(async (tx) => {
    const slug = await tx.get(slugRef);
    if (slug.exists) throw new AppError('already-exists', 'That URL is already taken');
    tx.set(slugRef, { workspaceId: wsRef.id });
  });

  const t = now();
  const batch = db.batch();
  batch.set(wsRef, {
    id: wsRef.id,
    name: input.name,
    slug: input.slug,
    kind: input.kind,
    ownerId: actor.uid,
    createdAt: t,
    updatedAt: t,
    settings: DEFAULT_WORKSPACE_SETTINGS,
    schemaVersion: SCHEMA_VERSION,
  });
  batch.set(wsRef.collection('members').doc(actor.uid), member);
  addMembership(batch, actor.uid, wsRef.id, input.name, 'owner');
  seedTeam(batch, wsRef.id, teamId, input.teamKey, input.teamName, false, [actor.uid]);
  for (const l of DEFAULT_LABELS) {
    const ref = wsRef.collection('labels').doc();
    batch.set(ref, { ...l, id: ref.id, teamId: null, parentId: null, createdAt: t });
  }
  await batch.commit();
  await audit(wsRef.id, actor, 'workspace.created', 'workspace', wsRef.id, { slug: input.slug });
  return { workspaceId: wsRef.id, teamId };
}

/** Owner only. A paused workspace is read-only for everyone until the owner revives it. */
export async function setWorkspacePaused(actor: Actor, raw: unknown) {
  if (actor.token) throw new AppError('permission-denied', 'Tokens cannot pause workspaces');
  const { workspaceId, paused } = parse(z.object({ workspaceId: idSchema, paused: z.boolean() }), raw);
  await authorize(actor, workspaceId, 'workspace.delete');
  const t = now();
  await db.doc(`workspaces/${workspaceId}`).update({ pausedAt: paused ? t : null, updatedAt: t });
  await audit(workspaceId, actor, paused ? 'workspace.paused' : 'workspace.resumed', 'workspace', workspaceId);
  return { ok: true };
}

export const createTeamInput = z.object({
  workspaceId: idSchema,
  name: z.string().trim().min(1).max(80),
  key: teamKeySchema,
  private: z.boolean().default(false),
});

export async function createTeam(actor: Actor, raw: unknown) {
  const input = parse(createTeamInput, raw);
  const ctx = await authorize(actor, input.workspaceId, 'teams.create');
  const teams = db.collection(`workspaces/${input.workspaceId}/teams`);
  const dup = await teams.where('key', '==', input.key).limit(1).get();
  if (!dup.empty) throw new AppError('already-exists', `Team key ${input.key} is already used`);
  const count = await teams.count().get();
  if (count.data().count >= 200) throw new AppError('resource-exhausted', 'Team limit reached');
  const teamId = teams.doc().id;
  const batch = db.batch();
  // A new project takes the workspace's statuses.
  const existing = await db.collection(`workspaces/${input.workspaceId}/statuses`).limit(1000).get();
  const shared = workspaceStatuses(existing.docs.map((d) => d.data() as WorkflowStatus));
  seedTeam(batch, input.workspaceId, teamId, input.key, input.name, input.private, [actor.uid], shared.length ? shared : DEFAULT_STATUSES);
  batch.update(db.doc(`workspaces/${input.workspaceId}/members/${actor.uid}`), {
    teamIds: [...new Set([...(ctx.member.teamIds ?? []), teamId])].slice(0, 100),
  });
  await batch.commit();
  await audit(input.workspaceId, actor, 'team.created', 'team', teamId, { key: input.key, private: input.private });
  return { teamId };
}

// ---------------------------------------------------------------- invitations
const INVITE_TTL_MS = 14 * 86_400_000;

function inviteIndex(email: string) {
  return db.doc(`_server/inviteIndex/emails/${encodeURIComponent(email)}`);
}

function inviteEntry(email: string, workspaceId: string) {
  return inviteIndex(email).collection('inviteEntries').doc(workspaceId);
}

async function assertTeamsExist(get: (refs: DocumentReference[]) => Promise<DocumentSnapshot[]>, workspaceId: string, teamIds: string[]) {
  const ids = [...new Set(teamIds)];
  if (!ids.length) return ids;
  const snaps = await get(ids.map((id) => db.doc(`workspaces/${workspaceId}/teams/${id}`)));
  if (snaps.some((t) => !t.exists || t.get('archivedAt'))) throw new AppError('invalid-argument', 'Unknown team');
  return ids;
}

export async function createInvite(actor: Actor, raw: unknown) {
  const input = parse(createInviteInput, raw);
  const { workspaceId, email, role } = input;
  const invites = db.collection(`workspaces/${workspaceId}/invites`);
  const index = inviteEntry(email, workspaceId);
  const ref = invites.doc();
  const result = await db.runTransaction(async (tx) => {
    await tx.get(index);
    const ctx = await authorize(actor, workspaceId, 'members.invite', tx);
    if (!canAssignRole(ctx.role, null, role)) throw new AppError('permission-denied', 'You cannot invite with that role');
    const teamIds = await assertTeamsExist((refs) => tx.getAll(...refs), workspaceId, input.teamIds);
    const projectAccess = input.projectAccess ?? 'all';
    const projectIds = [...new Set(input.projectIds)];
    const named = projectIds.length ? await tx.getAll(...projectIds.map((id) => db.doc(`workspaces/${workspaceId}/projects/${id}`))) : [];
    if (named.some((p) => !p.exists)) throw new AppError('invalid-argument', 'Unknown project');
    const t = now();
    const pending = await tx.get(invites.where('email', '==', email).where('acceptedAt', '==', null)
      .where('revokedAt', '==', null).where('expiresAt', '>', t).limit(1));
    const existing = pending.docs[0];
    const expiresAt = existing ? Number(existing.get('expiresAt')) : t + INVITE_TTL_MS;
    const inviteId = existing?.id ?? ref.id;
    if (!existing) {
      tx.create(ref, {
        id: inviteId, email, role, invitedBy: actor.uid, createdAt: t, expiresAt,
        acceptedAt: null, revokedAt: null, teamIds, projectAccess, projectIds,
        // The invited person cannot read the workspace yet, so the invitation names it.
        workspaceName: (await tx.get(db.doc(`workspaces/${workspaceId}`))).get('name') as string,
      });
    } else if (teamIds.length || projectIds.length) {
      // Re-inviting someone into more teams adds those teams to the pending invite.
      const merged = [...new Set([...((existing.get('teamIds') as string[] | undefined) ?? []), ...teamIds])].slice(0, 50);
      const projects = [...new Set([...((existing.get('projectIds') as string[] | undefined) ?? []), ...projectIds])].slice(0, 50);
      tx.update(existing.ref, { teamIds: merged, projectIds: projects });
    }
    tx.set(index, { inviteId, role: existing ? existing.get('role') : role, expireAt: new Date(expiresAt) });
    return { inviteId, existing: Boolean(existing) };
  });
  if (!result.existing) await audit(workspaceId, actor, 'invite.created', 'invite', result.inviteId, { role, teamIds: input.teamIds });
  return result;
}

export async function revokeInvite(actor: Actor, raw: unknown) {
  const { workspaceId, inviteId } = parse(z.object({ workspaceId: idSchema, inviteId: idSchema }), raw);
  const ref = db.doc(`workspaces/${workspaceId}/invites/${inviteId}`);
  await db.runTransaction(async (tx) => {
    await authorize(actor, workspaceId, 'members.invite', tx);
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AppError('not-found', 'Invite not found');
    const index = await tx.get(inviteEntry(snap.get('email') as string, workspaceId));
    tx.update(ref, { revokedAt: now() });
    if (index.get('inviteId') === inviteId) tx.delete(index.ref);
  });
  await audit(workspaceId, actor, 'invite.revoked', 'invite', inviteId);
  return { ok: true };
}

const invitePageSize = 50;
const invitePageInput = z.object({
  cursor: z.object({ workspaceId: idSchema, inviteId: idSchema, expiresAt: z.number().int().min(0).max(253_402_300_799_999) }).optional(),
});

/** Invites addressed to the caller's verified email. */
export async function listMyInvitesPage(actor: Actor, raw: unknown = {}) {
  const { cursor } = parse(invitePageInput, raw);
  const user = await auth.getUser(actor.uid);
  if (!user.email || !user.emailVerified) return { items: [] };
  const email = user.email.toLowerCase();
  const index = inviteIndex(email);
  const skipBefore = now();
  // Old discovery documents are migration markers. Query live invites directly for those emails.
  const legacy = (await index.get()).exists;
  let query = legacy
    ? db.collectionGroup('invites').where('email', '==', email).where('acceptedAt', '==', null)
      .where('revokedAt', '==', null).where('expiresAt', '>', skipBefore).orderBy('expiresAt')
    : index.collection('inviteEntries').where('expireAt', '>', new Date(skipBefore)).orderBy('expireAt');
  query = query.orderBy(FieldPath.documentId());
  if (cursor) {
    query = legacy
      ? query.startAfter(cursor.expiresAt, db.doc(`workspaces/${cursor.workspaceId}/invites/${cursor.inviteId}`))
      : query.startAfter(new Date(cursor.expiresAt), cursor.workspaceId);
  }
  const page = await query.limit(invitePageSize + 1).get();
  const invites = page.docs.slice(0, invitePageSize).map((doc) => ({
    workspaceId: legacy ? doc.ref.parent.parent!.id : doc.id,
    inviteId: legacy ? doc.id : doc.get('inviteId') as string,
    role: doc.get('role') as Role,
    expiresAt: legacy ? Number(doc.get('expiresAt')) : (doc.get('expireAt') as Timestamp).toMillis(),
  }));
  if (!invites.length) return { items: [] };
  const workspaceIds = [...new Set(invites.map((invite) => invite.workspaceId))];
  const workspaces = await db.getAll(...workspaceIds.map((id) => db.doc(`workspaces/${id}`)));
  const names = new Map(workspaces.filter((workspace) => workspace.exists).map((workspace) => [workspace.id, workspace.get('name') as string]));
  const items = invites.filter((invite) => names.has(invite.workspaceId)).map(({ workspaceId, inviteId, role }) =>
    ({ workspaceId, inviteId, role, workspaceName: names.get(workspaceId)! }));
  const last = invites.at(-1)!;
  return {
    items,
    nextCursor: page.size > invitePageSize
      ? { workspaceId: last.workspaceId, inviteId: last.inviteId, expiresAt: last.expiresAt }
      : undefined,
  };
}

export async function listMyInvites(actor: Actor) {
  return (await listMyInvitesPage(actor)).items;
}

export async function acceptInvite(actor: Actor, raw: unknown) {
  const input = parse(z.object({ workspaceId: idSchema, inviteId: idSchema }), raw);
  const user = await auth.getUser(actor.uid);
  if (!user.email || !user.emailVerified) throw new AppError('permission-denied', 'A verified email is required');
  const email = user.email.toLowerCase();
  const inviteRef = db.doc(`workspaces/${input.workspaceId}/invites/${input.inviteId}`);
  const memberRef = db.doc(`workspaces/${input.workspaceId}/members/${actor.uid}`);
  const [wsSnap, deleting] = await db.getAll(db.doc(`workspaces/${input.workspaceId}`), db.doc(`_server/workspaceDeletions/items/${input.workspaceId}`));
  if (!wsSnap!.exists || deleting!.exists) throw new AppError('not-found', 'Invite not found');

  const teams = await db.collection(`workspaces/${input.workspaceId}/teams`).where('private', '==', false).limit(50).get();
  return db.runTransaction(async (tx) => {
    const inv = await tx.get(inviteRef);
    // Same error for all failure modes — don't leak invite existence.
    const bad = () => new AppError('not-found', 'Invite not found or expired');
    if (!inv.exists) throw bad();
    if (inv.get('email') !== email) throw bad();
    if (inv.get('acceptedAt') || inv.get('revokedAt') || (inv.get('expiresAt') as number) <= now()) throw bad();
    const existing = await tx.get(memberRef);
    if (existing.exists && !existing.get('deactivated')) return { workspaceId: input.workspaceId, alreadyMember: true };
    const role = inv.get('role') as Role;
    // Guests/viewers get no teams by default; admins assign them explicitly (or name teams on the invite).
    const invited = ((inv.get('teamIds') as string[] | undefined) ?? []).slice(0, 50);
    const invitedTeams = invited.length ? await tx.getAll(...invited.map((id) => db.doc(`workspaces/${input.workspaceId}/teams/${id}`))) : [];
    const liveInvited = invitedTeams.filter((t) => t.exists && !t.get('archivedAt'));
    const defaults = role === 'guest' || role === 'viewer' ? [] : teams.docs.map((d) => d.id);
    const teamIds = [...new Set([...defaults, ...liveInvited.map((t) => t.id)])].slice(0, 100);
    const index = await tx.get(inviteEntry(email, input.workspaceId));
    const projects = await readProjects(input.workspaceId, tx);
    const projectAccess = (inv.get('projectAccess') as ProjectAccess | undefined) ?? 'all';
    // A project deleted since the invite was sent is just skipped.
    const named = ((inv.get('projectIds') as string[] | undefined) ?? []).filter((id) => projects.some((p) => p.id === id));
    for (const t of liveInvited) if (t.get('private') === true) tx.update(t.ref, { memberIds: FieldValue.arrayUnion(actor.uid) });
    writeProjectAccess(tx, projects, actor.uid, projectAccess, named, false);
    const m = { ...memberRecord(user, role, teamIds), projectAccess };
    tx.set(memberRef, { ...m, membershipGeneration: (Number(existing.get('membershipGeneration') ?? 0)) + 1 });
    tx.set(db.doc(`users/${actor.uid}/memberships/${input.workspaceId}`), {
      workspaceId: input.workspaceId,
      name: wsSnap!.get('name'),
      role,
      joinedAt: now(),
    });
    tx.update(inviteRef, { acceptedAt: now(), acceptedBy: actor.uid });
    if (index.get('inviteId') === input.inviteId) tx.delete(index.ref);
    return { workspaceId: input.workspaceId, alreadyMember: false };
  }).then(async (r) => {
    await audit(input.workspaceId, actor, 'invite.accepted', 'member', actor.uid);
    return r;
  });
}

/** The invitee turns an invitation down (it disappears from their list; admins see it as revoked). */
export async function declineInvite(actor: Actor, raw: unknown) {
  const input = parse(z.object({ workspaceId: idSchema, inviteId: idSchema }), raw);
  const user = await auth.getUser(actor.uid);
  if (!user.email || !user.emailVerified) throw new AppError('permission-denied', 'A verified email is required');
  const email = user.email.toLowerCase();
  const ref = db.doc(`workspaces/${input.workspaceId}/invites/${input.inviteId}`);
  await db.runTransaction(async (tx) => {
    const inv = await tx.get(ref);
    if (!inv.exists || inv.get('email') !== email || inv.get('acceptedAt') || inv.get('revokedAt')) throw new AppError('not-found', 'Invite not found or expired');
    const index = await tx.get(inviteEntry(email, input.workspaceId));
    tx.update(ref, { revokedAt: now(), declinedAt: now() });
    if (index.get('inviteId') === input.inviteId) tx.delete(index.ref);
  });
  await audit(input.workspaceId, actor, 'invite.declined', 'invite', input.inviteId);
  return { ok: true };
}

// ---------------------------------------------------------------- member management
export const updateMemberInput = z.object({
  workspaceId: idSchema,
  userId: idSchema,
  role: roleSchema.optional(),
  teamIds: z.array(idSchema).max(100).optional(),
  deactivated: z.boolean().optional(),
  projectAccess: z.enum(PROJECT_ACCESS).optional(),
  /** With projectAccess custom: the exact set of shared projects. */
  projectIds: z.array(idSchema).max(200).optional(),
});

function membershipLock(workspaceId: string) {
  return db.doc(`workspaces/${workspaceId}/_server/membership`);
}

export async function updateMember(actor: Actor, raw: unknown) {
  const input = parse(updateMemberInput, raw);
  const { workspaceId, userId } = input;
  const ws = db.collection('workspaces').doc(workspaceId);
  const ref = ws.collection('members').doc(userId);
  const index = db.doc(`users/${userId}/memberships/${workspaceId}`);
  const lock = membershipLock(workspaceId);
  const result = await db.runTransaction(async (tx) => {
    await tx.get(lock);
    const ctx = await authorize(actor, workspaceId, 'members.manage', tx);
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('leftAt') != null) throw new AppError('not-found', 'Member not found');
    const current = snap.get('role') as Role;
    const wasDeactivated = snap.get('deactivated') === true;
    const deactivated = input.deactivated ?? wasDeactivated;
    const role = input.role ?? current;
    const patch: Record<string, unknown> = {};
    if (role !== current) {
      if (!canAssignRole(ctx.role, current, role)) throw new AppError('permission-denied', 'You cannot assign that role');
      patch.role = role;
    }
    if (input.deactivated !== undefined) {
      if (userId === actor.uid) throw new AppError('failed-precondition', 'You cannot deactivate yourself');
      if (!canAssignRole(ctx.role, current, current)) throw new AppError('permission-denied', 'You cannot change this member');
      patch.deactivated = deactivated;
    }
    if (!wasDeactivated && current === 'owner' && (role !== 'owner' || deactivated)) {
      await assertAnotherOwner(tx, workspaceId, userId);
    }
    if (input.teamIds) {
      const teamRefs = [...new Set(input.teamIds)].map((id) => ws.collection('teams').doc(id));
      const teams = teamRefs.length ? await tx.getAll(...teamRefs) : [];
      if (teams.some((team) => !team.exists)) throw new AppError('invalid-argument', 'Unknown team');
      patch.teamIds = input.teamIds;
    }
    if (input.projectAccess) patch.projectAccess = input.projectAccess;
    if (!Object.keys(patch).length) return null;
    const projects = input.projectAccess ? await readProjects(workspaceId, tx) : [];
    const wsSnap = wasDeactivated && !deactivated ? await tx.get(ws) : null;
    const accessRemoved = !wasDeactivated && deactivated;
    if (accessRemoved) {
      await revokeTokensFor(tx, workspaceId, userId);
    }
    if (wasDeactivated !== deactivated) patch.membershipGeneration = Number(snap.get('membershipGeneration') ?? 0) + 1;
    tx.update(ref, patch);
    if (input.projectAccess) {
      // Narrowing from "all" without picking keeps today's projects; picking replaces them.
      const keepCurrent = input.projectAccess === 'custom' && !input.projectIds && (snap.get('projectAccess') ?? 'all') === 'all';
      writeProjectAccess(tx, projects, userId, keepCurrent ? 'current' : input.projectAccess, input.projectIds ?? [], input.projectAccess === 'custom' && input.projectIds !== undefined);
    }
    tx.set(lock, { updatedAt: now() });
    if (deactivated) tx.delete(index);
    else if (wsSnap) {
      tx.set(index, { workspaceId, name: wsSnap.get('name'), role, joinedAt: snap.get('joinedAt') });
    } else if (role !== current) tx.set(index, { role }, { merge: true });
    return { current, patch, accessRemoved };
  });
  if (result) {
    if (result.accessRemoved) await purgeNotificationsFor(workspaceId, userId);
    await audit(workspaceId, actor, 'member.updated', 'member', userId, { from: result.current, ...result.patch });
  }
  return { ok: true };
}

async function assertAnotherOwner(tx: Transaction, workspaceId: string, exceptUid: string) {
  const query = db.collection(`workspaces/${workspaceId}/members`).where('role', '==', 'owner').where('deactivated', '==', false).limit(2);
  const owners = await tx.get(query);
  if (!owners.docs.some((d) => d.id !== exceptUid)) {
    throw new AppError('failed-precondition', 'A workspace must keep at least one owner');
  }
}

export async function leaveWorkspace(actor: Actor, raw: unknown) {
  const { workspaceId } = parse(z.object({ workspaceId: idSchema }), raw);
  const lock = membershipLock(workspaceId);
  await db.runTransaction(async (tx) => {
    await tx.get(lock);
    const ctx = await loadWorkspaceContext(actor, workspaceId, tx);
    if (ctx.role === 'owner') await assertAnotherOwner(tx, workspaceId, actor.uid);
    await revokeTokensFor(tx, workspaceId, actor.uid);
    tx.update(db.doc(`workspaces/${workspaceId}/members/${actor.uid}`), {
      deactivated: true,
      leftAt: now(),
      teamIds: [],
      membershipGeneration: (ctx.member.membershipGeneration ?? 0) + 1,
    });
    tx.delete(db.doc(`users/${actor.uid}/memberships/${workspaceId}`));
    tx.set(lock, { updatedAt: now() });
  });
  await purgeNotificationsFor(workspaceId, actor.uid);
  await audit(workspaceId, actor, 'member.left', 'member', actor.uid);
  return { ok: true };
}

/** Adds a member to a team or removes them (admins: teams.manage). Team membership grants access to private teams. */
export async function setTeamMember(actor: Actor, raw: unknown) {
  const input = parse(setTeamMemberInput, raw);
  const { workspaceId, teamId, userId } = input;
  const teamRef = db.doc(`workspaces/${workspaceId}/teams/${teamId}`);
  const memberRef = db.doc(`workspaces/${workspaceId}/members/${userId}`);
  const changed = await db.runTransaction(async (tx) => {
    await authorize(actor, workspaceId, 'teams.manage', tx);
    const [team, member] = await tx.getAll(teamRef, memberRef);
    if (!team!.exists) throw new AppError('not-found', 'Team not found');
    if (!member!.exists || member!.get('deactivated') || member!.get('leftAt') != null) throw new AppError('not-found', 'Member not found');
    const current = (member!.get('teamIds') as string[] | undefined) ?? [];
    if (current.includes(teamId) === input.member) return false;
    if (input.member && current.length >= 100) throw new AppError('resource-exhausted', 'A member can belong to at most 100 teams');
    tx.update(memberRef, { teamIds: input.member ? FieldValue.arrayUnion(teamId) : FieldValue.arrayRemove(teamId) });
    if (team!.get('private') === true) {
      tx.update(teamRef, { memberIds: input.member ? FieldValue.arrayUnion(userId) : FieldValue.arrayRemove(userId), updatedAt: now() });
    }
    return true;
  });
  if (changed) await audit(workspaceId, actor, input.member ? 'team.member_added' : 'team.member_removed', 'team', teamId, { userId });
  return { ok: true };
}

// ---------------------------------------------------------------- API tokens
export const TOKEN_PREFIX = 'brp_';

export const createTokenInput = z.object({
  workspaceId: idSchema,
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(TOKEN_SCOPES)).min(1).max(TOKEN_SCOPES.length),
  expiresInDays: z.number().int().min(1).max(365).nullable().default(90),
});

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createApiToken(actor: Actor, raw: unknown) {
  if (actor.token) throw new AppError('permission-denied', 'Tokens cannot mint tokens');
  const input = parse(createTokenInput, raw);
  const tokens = db.collection(`workspaces/${input.workspaceId}/apiTokens`);
  const ref = tokens.doc();
  const lock = db.doc(`workspaces/${input.workspaceId}/_server/tokenIssuance/users/${actor.uid}`);
  // Token format: brp_<workspaceId>.<tokenId>.<secret>
  const secret = randomBytes(32).toString('base64url');
  const token = `${TOKEN_PREFIX}${input.workspaceId}.${ref.id}.${secret}`;
  await db.runTransaction(async (tx) => {
    await tx.get(lock);
    const ctx = await authorize(actor, input.workspaceId, 'tokens.create', tx);
    if (input.scopes.includes('admin') && !ctx.permissions.has('members.manage')) {
      throw new AppError('permission-denied', 'Only admins can create admin-scoped tokens');
    }
    const membershipGeneration = ctx.member.membershipGeneration ?? 0;
    const mine = await tx.get(tokens.where('userId', '==', actor.uid).where('revokedAt', '==', null)
      .where('membershipGeneration', '==', membershipGeneration).limit(50));
    if (mine.size >= 50) throw new AppError('resource-exhausted', 'Too many active tokens');
    const t = now();
    tx.create(ref, {
      id: ref.id,
      userId: actor.uid,
      workspaceId: input.workspaceId,
      membershipGeneration,
      name: input.name,
      hash: sha256(secret),
      prefix: `${TOKEN_PREFIX}${ref.id.slice(0, 6)}`,
      scopes: input.scopes,
      createdAt: t,
      expiresAt: input.expiresInDays ? t + input.expiresInDays * 86_400_000 : null,
      lastUsedAt: null,
      revokedAt: null,
    });
    tx.set(lock, { updatedAt: t });
  });
  await audit(input.workspaceId, actor, 'token.created', 'apiToken', ref.id, { scopes: input.scopes });
  return { tokenId: ref.id, token }; // shown once
}

export async function revokeApiToken(actor: Actor, raw: unknown) {
  const input = parse(z.object({ workspaceId: idSchema, tokenId: idSchema }), raw);
  const ctx = await loadWorkspaceContext(actor, input.workspaceId);
  const ref = db.doc(`workspaces/${input.workspaceId}/apiTokens/${input.tokenId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new AppError('not-found', 'Token not found');
  if (snap.get('userId') !== actor.uid && !ctx.permissions.has('members.manage')) throw new AppError('not-found', 'Token not found');
  await ref.update({ revokedAt: now() });
  await audit(input.workspaceId, actor, 'token.revoked', 'apiToken', input.tokenId);
  return { ok: true };
}

/** Former members keep no inbox copies of workspace data (titles of issues they can no longer see — BR-03). */
async function purgeNotificationsFor(workspaceId: string, uid: string) {
  for (let round = 0; round < 20; round++) {
    const snap = await db.collection(`users/${uid}/notifications`).where('workspaceId', '==', workspaceId).limit(400).get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

async function revokeTokensFor(tx: Transaction, workspaceId: string, uid: string) {
  const query = db.collection(`workspaces/${workspaceId}/apiTokens`).where('userId', '==', uid).where('revokedAt', '==', null).limit(100);
  const snap = await tx.get(query);
  snap.docs.forEach((d) => tx.update(d.ref, { revokedAt: now() }));
}

/** Verifies a bearer token → Actor. Constant-time hash comparison. */
export async function verifyApiToken(bearer: string, via: 'api' | 'mcp', recordUsage = true): Promise<Actor> {
  const m = /^(?:brp|ygp)_([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{20,100})$/.exec(bearer);
  if (!m) throw new AppError('unauthenticated', 'Invalid token');
  const [, workspaceId, tokenId, secret] = m as unknown as [string, string, string, string];
  const snap = await db.doc(`workspaces/${workspaceId}/apiTokens/${tokenId}`).get();
  const fail = () => new AppError('unauthenticated', 'Invalid or expired token');
  if (!snap.exists) throw fail();
  const a = Buffer.from(sha256(secret), 'hex');
  const b = Buffer.from(String(snap.get('hash')), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw fail();
  if (snap.get('revokedAt')) throw fail();
  const exp = snap.get('expiresAt') as number | null;
  if (exp && exp < now()) throw fail();
  const membershipGeneration = snap.get('membershipGeneration') as number | undefined;
  if (membershipGeneration === undefined) throw fail();
  const uid = snap.get('userId') as string;
  const member = await db.doc(`workspaces/${workspaceId}/members/${uid}`).get();
  if (!member.exists || member.get('deactivated') || membershipGeneration !== (member.get('membershipGeneration') ?? 0)) throw fail();
  const user = await auth.getUser(uid).catch(() => null);
  if (!user || user.disabled) throw fail();
  // Throttled lastUsedAt write (≤ 1 per 5 min) to save writes.
  const last = (snap.get('lastUsedAt') as number | null) ?? 0;
  if (recordUsage && now() - last > 300_000) await snap.ref.update({ lastUsedAt: now() }).catch(() => undefined);
  return {
    uid: user.uid,
    email: user.email ?? null,
    via,
    token: { id: tokenId, workspaceId, membershipGeneration, scopes: snap.get('scopes') as TokenScope[] },
  };
}

export async function listWorkspacesFor(actor: Actor) {
  if (actor.token) {
    const ctx = await loadWorkspaceContext(actor, actor.token.workspaceId);
    const w = await db.doc(`workspaces/${ctx.workspaceId}`).get();
    return [{ id: w.id, name: w.get('name'), slug: w.get('slug'), role: ctx.role }];
  }
  const snap = await db.collection(`users/${actor.uid}/memberships`).limit(100).get();
  return snap.docs.map((d) => ({ id: d.id, name: d.get('name'), role: d.get('role') }));
}
