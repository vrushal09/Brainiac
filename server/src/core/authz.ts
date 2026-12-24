/**
 * Server-side authorization. The Admin SDK BYPASSES Security Rules, so every privileged
 * entry point (callables, REST API, MCP, triggers acting on behalf of users) must resolve
 * an Actor and check membership/permissions here before touching workspace data.
 */
import type { DocumentSnapshot } from '@brainiac/localdb/admin';
import { can, customRoleSchema, idSchema, isRole, PAUSED_PERMISSIONS, resolvePermissions, type CustomRole, type Member, type Permission, type Role, type TokenScope } from '@brainiac/domain';
import type { Transaction } from '@brainiac/localdb/admin';
import { db } from './admin.js';
import { AppError } from './errors.js';

export type Via = 'web' | 'api' | 'mcp' | 'automation' | 'integration' | 'agent' | 'system';

export interface Actor {
  uid: string;
  email: string | null;
  via: Via;
  /** Present for API/MCP token auth: restricts to one workspace and scopes. */
  token?: { id: string; workspaceId: string; scopes: TokenScope[]; membershipGeneration: number };
}

export type ServerMember = Member & { membershipGeneration?: number };

export interface WorkspaceContext {
  actor: Actor;
  workspaceId: string;
  member: ServerMember;
  role: Role;
  permissions: Set<Permission>;
  /** The workspace is paused: permissions are already narrowed to read-only. */
  paused: boolean;
}

/** Which token scope a permission requires (tokens are an additional cap on top of role). */
const SCOPE_FOR: Partial<Record<Permission, TokenScope>> = {
  'issues.create': 'issues:write',
  'issues.update': 'issues:write',
  'issues.delete': 'admin',
  'comments.create': 'comments:write',
  'projects.create': 'projects:write',
  'projects.update': 'projects:write',
  'projects.delete': 'admin',
  'documents.write': 'documents:write',
  'labels.manage': 'issues:write',
  'members.invite': 'admin',
  'members.manage': 'admin',
  'workspace.update': 'admin',
  'teams.create': 'admin',
  'teams.manage': 'admin',
  'workflows.manage': 'admin',
  'automations.manage': 'admin',
  'agents.manage': 'admin',
  'agents.run': 'issues:write',
  'integrations.manage': 'admin',
  'webhooks.manage': 'admin',
  'audit.read': 'admin',
  'export.run': 'admin',
  'import.run': 'admin',
  'tokens.create': 'admin',
  'views.create': 'read',
  'views.share': 'issues:write',
};

export async function loadWorkspaceContext(actor: Actor, workspaceId: string, tx?: Transaction): Promise<WorkspaceContext> {
  if (!workspaceId || !/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId)) {
    throw new AppError('invalid-argument', 'Invalid workspace id');
  }
  if (actor.token && actor.token.workspaceId !== workspaceId) {
    // Do not reveal whether the workspace exists.
    throw new AppError('permission-denied', 'Token is not valid for this workspace');
  }
  const ref = db.doc(`workspaces/${workspaceId}/members/${actor.uid}`);
  const wsDoc = db.doc(`workspaces/${workspaceId}`);
  const [snap, wsSnap] = await (tx ? tx.getAll(ref, wsDoc) : db.getAll(ref, wsDoc)) as [DocumentSnapshot, DocumentSnapshot];
  if (!snap.exists) throw new AppError('permission-denied', 'Not a member of this workspace');
  const member = snap.data() as ServerMember;
  if (member.deactivated) throw new AppError('permission-denied', 'Membership is deactivated');
  if (actor.token && actor.token.membershipGeneration !== (member.membershipGeneration ?? 0)) {
    throw new AppError('unauthenticated', 'Token no longer matches membership');
  }
  if (!isRole(member.role)) throw new AppError('permission-denied', 'Invalid membership role');
  let custom: CustomRole | null = null;
  if (member.customRoleId != null) {
    if (!idSchema.safeParse(member.customRoleId).success) throw new AppError('permission-denied', 'Invalid custom role');
    const customRef = db.doc(`workspaces/${workspaceId}/customRoles/${member.customRoleId}`);
    const c = await (tx ? tx.get(customRef) : customRef.get());
    const definition = customRoleSchema.safeParse(c.exists ? { ...c.data(), id: c.id } : null);
    if (!definition.success) throw new AppError('permission-denied', 'Invalid custom role');
    custom = definition.data;
  }
  const paused = wsSnap.get('pausedAt') != null;
  const resolved = resolvePermissions(member.role, custom);
  const permissions = paused ? new Set([...resolved].filter((p) => PAUSED_PERMISSIONS.has(p))) : resolved;
  return { actor, workspaceId, member, role: member.role, permissions, paused };
}

/** For background writers (runner, automations, sync) that act without a signed-in member. */
export async function isWorkspacePaused(workspaceId: string, tx?: Transaction): Promise<boolean> {
  const ref = db.doc(`workspaces/${workspaceId}`);
  return (await (tx ? tx.get(ref) : ref.get())).get('pausedAt') != null;
}

export function require(ctx: WorkspaceContext, permission: Permission): void {
  if (!ctx.permissions.has(permission)) {
    if (ctx.paused) throw new AppError('failed-precondition', 'This workspace is paused');
    throw new AppError('permission-denied', `Missing permission: ${permission}`);
  }
  if (ctx.actor.token) {
    const needed = SCOPE_FOR[permission] ?? 'read';
    const scopes = ctx.actor.token.scopes;
    if (!scopes.includes('admin') && !scopes.includes(needed)) {
      throw new AppError('permission-denied', `Token lacks scope: ${needed}`);
    }
  }
}

export async function authorize(actor: Actor, workspaceId: string, permission: Permission, tx?: Transaction): Promise<WorkspaceContext> {
  const ctx = await loadWorkspaceContext(actor, workspaceId, tx);
  require(ctx, permission);
  return ctx;
}

/** Team visibility — mirrors the team visibility rule. */
export function canSeeTeam(ctx: WorkspaceContext, teamId: string, teamPrivate: boolean): boolean {
  if (can(ctx.role, 'members.manage')) return true; // admin+
  if (ctx.member.teamIds?.includes(teamId)) return true;
  return (ctx.role === 'member' || ctx.role === 'owner') && !teamPrivate;
}

export function assertCanSeeTeam(ctx: WorkspaceContext, teamId: string, teamPrivate: boolean): void {
  if (!canSeeTeam(ctx, teamId, teamPrivate)) throw new AppError('not-found', 'Not found');
}

/** Teams this actor may see (bounded: teams per workspace ≤ 200). */
export async function visibleTeamIds(ctx: WorkspaceContext): Promise<string[]> {
  const teams = await db.collection(`workspaces/${ctx.workspaceId}/teams`).limit(200).get();
  return teams.docs
    .filter((t) => !t.get('archivedAt') && canSeeTeam(ctx, t.id, t.get('private') === true))
    .map((t) => t.id);
}
