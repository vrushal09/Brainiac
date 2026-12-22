/**
 * Role-based access control model.
 *
 * Workspace roles are stored on `workspaces/{ws}/members/{uid}.role`.
 *
 * Custom roles: a workspace may define `customRoles/{roleId}` documents that map to a base
 * role plus extra/removed permissions. Server-side (actions, API, MCP) authorization uses
 * the resolved permission set.
 */
import { z } from 'zod';

export const ROLES = ['owner', 'admin', 'member', 'guest', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_RANK: Record<Role, number> = {
  owner: 50,
  admin: 40,
  member: 30,
  guest: 20,
  viewer: 10,
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  guest: 'Guest',
  viewer: 'Read-only',
};

export const PERMISSIONS = [
  'workspace.read',
  'workspace.update',
  'workspace.delete',
  'workspace.billing',
  'members.read',
  'members.invite',
  'members.manage',
  'teams.create',
  'teams.manage',
  'projects.create',
  'projects.update',
  'projects.delete',
  'issues.read',
  'issues.create',
  'issues.update',
  'issues.delete',
  'comments.create',
  'labels.manage',
  'workflows.manage',
  'views.create',
  'views.share',
  'documents.read',
  'documents.write',
  'automations.manage',
  'agents.manage',
  'agents.run',
  'agents.merge',
  'integrations.manage',
  'webhooks.manage',
  'tokens.create',
  'audit.read',
  'export.run',
  'import.run',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: Permission[] = ['workspace.read', 'members.read', 'issues.read', 'documents.read'];
const GUEST: Permission[] = [...VIEWER, 'issues.create', 'issues.update', 'comments.create'];
const MEMBER: Permission[] = [
  ...GUEST,
  'projects.create',
  'projects.update',
  'labels.manage',
  'views.create',
  'views.share',
  'documents.write',
  'tokens.create',
  'teams.create',
  'agents.run', // dispatch / cancel agent runs on devices
  'agents.merge', // raise and merge the pull requests of runs done for them (admins: any run)
];
const ADMIN: Permission[] = [
  ...MEMBER,
  'workspace.update',
  'members.invite',
  'members.manage',
  'teams.manage',
  'projects.delete',
  'issues.delete',
  'workflows.manage',
  'automations.manage', // base grant; runtime may also honor a custom role
  'agents.manage', // devices + repositories
  'integrations.manage',
  'webhooks.manage',
  'audit.read',
  'export.run',
  'import.run',
];
const OWNER: Permission[] = [...ADMIN, 'workspace.delete', 'workspace.billing'];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set(OWNER),
  admin: new Set(ADMIN),
  member: new Set(MEMBER),
  guest: new Set(GUEST),
  viewer: new Set(VIEWER),
};

/** What stays allowed while a workspace is paused: reading, exporting, and the owner reviving or deleting it. */
export const PAUSED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'workspace.read', 'members.read', 'issues.read', 'documents.read', 'audit.read', 'export.run', 'workspace.delete',
]);

export const customRoleSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  name: z.string().trim().min(1).max(80),
  baseRole: z.enum(ROLES),
  grant: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
  revoke: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
});
export type CustomRole = z.infer<typeof customRoleSchema>;

export function resolvePermissions(role: Role, custom?: CustomRole | null): Set<Permission> {
  if (!custom) return new Set(ROLE_PERMISSIONS[role]);
  const definition = customRoleSchema.safeParse(custom);
  if (!definition.success) return new Set();
  const { baseRole, grant, revoke } = definition.data;
  const out = new Set(ROLE_PERMISSIONS[baseRole === 'owner' ? 'admin' : baseRole]);
  for (const permission of grant) if (ROLE_PERMISSIONS.admin.has(permission)) out.add(permission);
  if (!atLeast(role, 'admin')) out.delete('webhooks.manage');
  for (const permission of revoke) out.delete(permission);
  return out;
}

export function can(role: Role | null | undefined, permission: Permission, custom?: CustomRole | null): boolean {
  if (!role) return false;
  return resolvePermissions(role, custom).has(permission);
}

export function atLeast(role: Role | null | undefined, min: Role): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK[min];
}

/** Whether `actor` may assign `target` role to someone currently holding `current`. */
export function canAssignRole(actor: Role, current: Role | null, target: Role): boolean {
  if (!atLeast(actor, 'admin')) return false;
  // Only owners can create or demote owners/admins.
  if (target === 'owner' || current === 'owner') return actor === 'owner';
  if ((target === 'admin' || current === 'admin') && actor !== 'owner') return false;
  return true;
}

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

/**
 * Team visibility for a workspace member — the single definition shared by server checks and
 * notification fan-out (mirrors `canSeeTeam`). Deactivated members see nothing.
 */
export function memberCanSeeTeam(
  member: { role: Role; teamIds?: readonly string[] | null; deactivated?: boolean | null },
  teamId: string,
  teamPrivate: boolean,
): boolean {
  if (member.deactivated) return false;
  if (atLeast(member.role, 'admin')) return true;
  if (member.teamIds?.includes(teamId)) return true;
  return member.role === 'member' && !teamPrivate;
}
