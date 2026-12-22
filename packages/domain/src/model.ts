/**
 * Core domain entities. These are storage-agnostic: timestamps are epoch milliseconds,
 * references are plain string ids. The database adapters (web and server
 * `repo`) convert database timestamps <-> numbers at the boundary, which keeps business
 * logic portable to another backend (see docs/ARCHITECTURE.md → "Portability").
 */
import { z } from 'zod';
import type { AgentKind } from './agents.js';
import { ROLES } from './roles.js';

export const SCHEMA_VERSION = 1;

export const PRIORITIES = [0, 1, 2, 3, 4] as const; // 0 none, 1 urgent, 2 high, 3 medium, 4 low
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = {
  0: 'No priority',
  1: 'Urgent',
  2: 'High',
  3: 'Medium',
  4: 'Low',
};

export const STATUS_CATEGORIES = ['triage', 'backlog', 'unstarted', 'started', 'blocked', 'completed', 'canceled'] as const;
/** The categories work can be moved into. `triage` only still exists on issues filed before Triage was removed. */
export const ACTIVE_STATUS_CATEGORIES = STATUS_CATEGORIES.filter((c) => c !== 'triage');
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export const ISSUE_TYPES_DEFAULT = ['task', 'bug', 'feature', 'story', 'epic'] as const;

export const RELATION_TYPES = ['blocks', 'relates', 'duplicates'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const PROJECT_STATES = ['planned', 'active', 'paused', 'completed', 'canceled'] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
export const PROJECT_HEALTH = ['on_track', 'at_risk', 'off_track', 'none'] as const;
export type ProjectHealth = (typeof PROJECT_HEALTH)[number];

// ---------- Validation primitives ----------
export const idSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, 'invalid id');
export const teamKeySchema = z
  .string()
  .min(2)
  .max(6)
  .regex(/^[A-Z][A-Z0-9]*$/, 'Team key must be 2–6 uppercase letters/digits starting with a letter');
export const slugSchema = z
  .string()
  .min(3)
  .max(40)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'lowercase letters, digits and dashes');
export const titleSchema = z.string().trim().min(1, 'Title is required').max(255);
export const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
export const roleSchema = z.enum(ROLES);
export const prioritySchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
/** Rich text is stored as Markdown (portable, diffable, small) — max 100k chars (≪ 1 MiB doc limit). */
export const markdownSchema = z.string().max(100_000);

// ---------- Entities ----------
export interface UserProfile {
  id: string;
  displayName: string;
  email: string;
  photoURL: string | null;
  createdAt: number;
  updatedAt: number;
  defaultWorkspaceId?: string | null;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  kind: 'personal' | 'organization';
  ownerId: string;
  createdAt: number;
  updatedAt: number;
  settings: WorkspaceSettings;
  schemaVersion: number;
  /** Set by the owner (setWorkspacePaused): the workspace is read-only until revived. */
  pausedAt?: number | null;
}

export interface WorkspaceSettings {
  /** Who may join: invite-only (default) or anyone whose verified email is in allowedDomains. */
  joinPolicy: 'invite_only' | 'domain';
  allowedDomains: string[];
  defaultRole: 'member' | 'guest' | 'viewer';
  logoUrl: string | null;
  description?: string;
  terminology: Partial<Record<'issue' | 'project' | 'cycle' | 'team', string>>;
  features: Partial<Record<'cycles' | 'documents' | 'ai' | 'timeTracking' | 'automations', boolean>>;
  /** Days items stay in trash before purge. */
  trashRetentionDays: number;
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  joinPolicy: 'invite_only',
  allowedDomains: [],
  defaultRole: 'member',
  logoUrl: null,
  terminology: {},
  features: { cycles: true, documents: true, ai: false, timeTracking: true, automations: true },
  trashRetentionDays: 30,
};

/** all = every shared project, new ones too; current = every shared project that exists now; custom = picked ones. */
export const PROJECT_ACCESS = ['all', 'current', 'custom'] as const;
export type ProjectAccess = (typeof PROJECT_ACCESS)[number];

export interface Member {
  userId: string;
  role: (typeof ROLES)[number];
  customRoleId: string | null;
  displayName: string;
  email: string;
  photoURL: string | null;
  joinedAt: number;
  /** Team ids this member belongs to (bounded: ≤ 100). */
  teamIds: string[];
  deactivated: boolean;
  /** Which shared projects this person is on. Missing = all of them, new ones too. */
  projectAccess?: ProjectAccess;
  /** The AI this person has connected and uses in the desktop app; shown with their picture. */
  aiAgent?: AgentKind | null;
}

export interface Team {
  id: string;
  key: string;
  name: string;
  description: string;
  color: string;
  icon: string | null;
  private: boolean;
  /** Monotonic issue counter. Incremented in the same transaction as issue creation. */
  issueCounter: number;
  cyclesEnabled: boolean;
  cycleDurationWeeks: number;
  /** Roadmap dates, `YYYY-MM-DD`. */
  startDate?: string | null;
  targetDate?: string | null;
  /** Bounded list of member ids for private teams (≤ 200). Public teams: []. */
  memberIds: string[];
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface WorkflowStatus {
  id: string;
  teamId: string;
  name: string;
  category: StatusCategory;
  color: string;
  position: number;
  description: string;
}

export interface Label {
  id: string;
  name: string;
  color: string;
  /** null = workspace-wide label */
  teamId: string | null;
  parentId: string | null;
  createdAt: number;
}

export interface Issue {
  id: string;
  teamId: string;
  number: number;
  identifier: string; // e.g. ENG-101
  title: string;
  description: string; // markdown
  type: string;
  statusId: string;
  statusCategory: StatusCategory; // denormalized for cross-team queries
  priority: Priority;
  assigneeIds: string[]; // ≤ 10
  labelIds: string[]; // ≤ 30
  projectId: string | null;
  milestoneId: string | null;
  cycleId: string | null;
  parentId: string | null;
  estimate: number | null;
  startDate: string | null; // YYYY-MM-DD
  dueDate: string | null; // YYYY-MM-DD
  sortOrder: string; // fractional index
  subscriberIds: string[]; // ≤ 100
  customFields: Record<string, string | number | boolean | null>;
  recurrence: Recurrence | null;
  creatorId: string;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
  canceledAt: number | null;
  archivedAt: number | null;
  deletedAt: number | null; // trash
  draft: boolean;
  /** Lowercased tokens for prefix search (bounded ≤ 60). */
  searchTokens: string[];
  /** Present when this task is synced with a GitHub issue. */
  githubIssue?: GithubIssueRef | null;
  schemaVersion: number;
}

export interface GithubIssueRef {
  /** Repository slug, e.g. "owner/repo" (lowercase). */
  repo: string;
  /** GitHub issue number. */
  number: number;
  /** HTML URL on GitHub. */
  url: string;
  /** Last known GitHub state. */
  state: 'open' | 'closed';
  /** GitHub state_reason when closed or reopened. */
  stateReason?: 'completed' | 'not_planned' | 'reopened' | null;
  /** GitHub login of the issue creator. */
  author?: string | null;
  /** GitHub label names at last sync. */
  labels?: string[];
  /** Epoch ms when last synced with GitHub. */
  syncedAt: number;
  /** Epoch ms of GitHub's updated_at timestamp at last sync. */
  githubUpdatedAt?: number;
}

export interface Recurrence {
  /** RFC 5545-lite: FREQ=DAILY|WEEKLY|MONTHLY;INTERVAL=n */
  rule: string;
  nextAt: number | null;
}

export interface IssueRelation {
  id: string;
  type: RelationType;
  fromIssueId: string; // "from blocks to", "from duplicates to"
  toIssueId: string;
  createdBy: string;
  createdAt: number;
}

export interface Comment {
  id: string;
  issueId: string;
  authorId: string;
  body: string; // markdown
  mentions: string[];
  reactions: Record<string, string[]>; // emoji -> userIds
  createdAt: number;
  updatedAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  /** Display name for authors who aren't workspace members (automations, remote users). */
  authorName?: string;
}

export type ActivityKind =
  | 'created'
  | 'updated'
  | 'commented'
  | 'relation_added'
  | 'relation_removed'
  | 'archived'
  | 'restored'
  | 'deleted';

export interface Activity {
  id: string;
  issueId: string;
  actorId: string;
  /** 'user' | 'api' | 'mcp' | 'automation' */
  via: string;
  kind: ActivityKind;
  field: string | null;
  from: unknown;
  to: unknown;
  createdAt: number;
}

export interface Project {
  id: string;
  name: string;
  key: string | null;
  description: string;
  icon: string | null;
  color: string;
  state: ProjectState;
  health: ProjectHealth;
  leadId: string | null;
  memberIds: string[];
  teamIds: string[];
  startDate: string | null;
  targetDate: string | null;
  private: boolean;
  /** Denormalized counters maintained by Functions triggers. */
  issueCount: number;
  completedIssueCount: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface Milestone {
  id: string;
  projectId: string;
  name: string;
  targetDate: string | null;
  position: number;
}

export interface View {
  id: string;
  name: string;
  ownerId: string;
  shared: boolean;
  filters: IssueFilter;
  display: ViewDisplay;
  createdAt: number;
  updatedAt: number;
}

export interface ViewDisplay {
  layout: 'list' | 'board' | 'table' | 'calendar' | 'timeline';
  /** `field:<id>` groups by a select custom field. */
  groupBy: 'status' | 'assignee' | 'priority' | 'project' | 'label' | 'cycle' | 'none' | `field:${string}`;
  orderBy: 'manual' | 'priority' | 'updatedAt' | 'createdAt' | 'dueDate' | `field:${string}`;
  showSubIssues: boolean;
  showCompleted: 'all' | 'week' | 'none';
}

export interface IssueFilter {
  teamIds?: string[];
  statusIds?: string[];
  statusCategories?: StatusCategory[];
  assigneeIds?: (string | null)[];
  labelIds?: string[];
  priorities?: Priority[];
  projectIds?: (string | null)[];
  cycleIds?: (string | null)[];
  creatorIds?: string[];
  dueBefore?: string;
  dueAfter?: string;
  text?: string;
  includeArchived?: boolean;
  /**
   * Custom field filters: field id → accepted values (any of). `null` matches issues without a value,
   * `'__set'` matches any value; otherwise the stored value (select option id, `true`/`false`, …).
   */
  customFields?: Record<string, (string | number | boolean | null)[]>;
}

export interface Document {
  id: string;
  title: string;
  content: string; // markdown
  parentId: string | null;
  projectId: string | null;
  /** The project (stored as a team) whose Documents page lists it; absent for workspace documents. */
  teamId?: string | null;
  /** True when linked to a private project; readers = that project's readers. Server/rules-validated. */
  restricted: boolean;
  icon: string | null;
  authorId: string;
  lastEditedBy: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  searchTokens: string[];
  /** Set on documents an agent wrote: a workflow report, or the notes of a coding-agent run. */
  source?: 'workflow' | 'agent';
}

/** A document an agent wrote. Older ones carry no `source`: agent notes have a `run-` id, and `knownIds` are a workflow's own documents. */
export const isAgentDocument = (d: Pick<Document, 'id' | 'source'>, knownIds?: ReadonlySet<string>) => !!d.source || d.id.startsWith('run-') || !!knownIds?.has(d.id);

export interface Notification {
  id: string;
  workspaceId: string;
  kind: 'assigned' | 'mentioned' | 'commented' | 'status_changed' | 'due_soon' | 'invited' | 'automation' | 'approval' | 'agent_run' | 'message';
  /** Present when the notification comes from a chat message. */
  chatId?: string | null;
  issueId: string | null;
  issueIdentifier: string | null;
  title: string;
  actorId: string | null;
  createdAt: number;
  readAt: number | null;
  archivedAt: number | null;
  /** Present on kind 'approval': an agent action awaiting this user's decision (YG-14). */
  approval?: { id: string; summary: string; tokenName: string | null; status: 'pending' | 'approved' | 'denied'; expiresAt: number };
}

export interface Invite {
  id: string;
  email: string; // lowercased
  role: (typeof ROLES)[number];
  invitedBy: string;
  createdAt: number;
  expiresAt: number;
  acceptedAt: number | null;
  revokedAt: number | null;
  /** Teams the invitee joins on accept, in addition to the default public teams for members+. */
  teamIds?: string[];
  projectAccess?: ProjectAccess;
  /** Projects joined on accept, whatever projectAccess says (private ones included). */
  projectIds?: string[];
}

export interface AuditLog {
  id: string;
  actorId: string;
  via: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export const TOKEN_SCOPES = [
  'read',
  'issues:write',
  'comments:write',
  'projects:write',
  'documents:write',
  'admin',
] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export interface ApiToken {
  id: string;
  userId: string;
  workspaceId: string;
  name: string;
  /** sha256(secret) hex — the secret itself is shown once and never stored. */
  hash: string;
  prefix: string; // first chars for identification, e.g. "ygp_ab12"
  scopes: TokenScope[];
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

// ---------- Input schemas (shared by web, API, MCP) ----------
export const createWorkspaceInput = z.object({
  name: z.string().trim().min(1).max(80),
  slug: slugSchema,
  kind: z.enum(['personal', 'organization']),
  teamName: z.string().trim().min(1).max(80).default('Project 1'),
  teamKey: teamKeySchema.default('PRJ'),
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInput>;

export const createIssueInput = z.object({
  teamId: idSchema,
  title: titleSchema,
  description: markdownSchema.default(''),
  type: z.string().min(1).max(40).default('task'),
  statusId: idSchema.optional(),
  priority: prioritySchema.default(0),
  assigneeIds: z.array(idSchema).max(10).default([]),
  labelIds: z.array(idSchema).max(30).default([]),
  projectId: idSchema.nullable().default(null),
  milestoneId: idSchema.nullable().default(null),
  parentId: idSchema.nullable().default(null),
  estimate: z.number().min(0).max(1000).nullable().default(null),
  startDate: dateOnlySchema.nullable().default(null),
  dueDate: dateOnlySchema.nullable().default(null),
  customFields: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).default({}),
  draft: z.boolean().default(false),
});
export type CreateIssueInput = z.input<typeof createIssueInput>;

/**
 * PATCH schema: every field optional and WITHOUT defaults — a partial update must never
 * reset fields the caller didn't send (zod keeps .default() through .partial()).
 */
export const updateIssueInput = z
  .object({
    title: titleSchema,
    description: markdownSchema,
    type: z.string().min(1).max(40),
    statusId: idSchema,
    priority: prioritySchema,
    assigneeIds: z.array(idSchema).max(10),
    labelIds: z.array(idSchema).max(30),
    projectId: idSchema.nullable(),
    milestoneId: idSchema.nullable(),
    parentId: idSchema.nullable(),
    estimate: z.number().min(0).max(1000).nullable(),
    startDate: dateOnlySchema.nullable(),
    dueDate: dateOnlySchema.nullable(),
    customFields: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])),
    sortOrder: z.string().min(1).max(64),
  })
  .partial()
  .strict();
export type UpdateIssueInput = z.infer<typeof updateIssueInput>;

/** Fields a client may change directly in database (checked by the server). */
export const CLIENT_MUTABLE_ISSUE_FIELDS = [
  'title',
  'description',
  'type',
  'statusId',
  'statusCategory',
  'priority',
  'assigneeIds',
  'labelIds',
  'projectId',
  'milestoneId',
  'parentId',
  'estimate',
  'startDate',
  'dueDate',
  'sortOrder',
  'subscriberIds',
  'customFields',
  'recurrence',
  'updatedAt',
  'startedAt',
  'completedAt',
  'canceledAt',
  'archivedAt',
  'deletedAt',
  'draft',
  'searchTokens',
  'lastActorId',
  'lastVia',
] as const;

export const createCommentInput = z.object({
  issueId: idSchema,
  body: z.string().trim().min(1).max(20_000),
});

export const createProjectInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: markdownSchema.default(''),
  teamIds: z.array(idSchema).max(20).default([]),
  leadId: idSchema.nullable().default(null),
  state: z.enum(PROJECT_STATES).default('planned'),
  startDate: dateOnlySchema.nullable().default(null),
  targetDate: dateOnlySchema.nullable().default(null),
  color: colorSchema.default('#FD5F8E'),
  private: z.boolean().default(false),
});

export const createInviteInput = z.object({
  workspaceId: idSchema,
  email: z.string().trim().toLowerCase().email().max(254),
  role: z.enum(['admin', 'member', 'guest', 'viewer']),
  /** Teams to add the invitee to when they accept (private teams included). */
  teamIds: z.array(idSchema).max(50).default([]),
  projectAccess: z.enum(PROJECT_ACCESS).optional(),
  projectIds: z.array(idSchema).max(50).default([]),
});

export const deleteWorkspaceInput = z.object({
  workspaceId: idSchema,
  /** The workspace URL key, typed by the owner to confirm. */
  confirmSlug: z.string().trim().min(1).max(80),
});

export const setTeamMemberInput = z.object({
  workspaceId: idSchema,
  teamId: idSchema,
  userId: idSchema,
  member: z.boolean(),
});

// ---------------------------------------------------------------- all-workspaces dashboard (myDashboard callable)
export interface DashboardIssue {
  id: string; identifier: string; title: string; teamId: string; statusId: string; statusCategory: StatusCategory;
  priority: Priority; dueDate: string | null; projectId: string | null; updatedAt: number;
  startedAt: number | null; completedAt: number | null; canceledAt: number | null;
}
export interface DashboardWorkspace {
  id: string; name: string; kind: string; role: string;
  teams: { id: string; key: string; name: string }[];
  statuses: { id: string; teamId: string; name: string; category: StatusCategory; color: string; position: number }[];
  issues: DashboardIssue[];
  projects: { id: string; name: string; state: string; color: string; targetDate: string | null; issueCount: number; completedIssueCount: number; leadId: string | null }[];
  error?: string;
}

