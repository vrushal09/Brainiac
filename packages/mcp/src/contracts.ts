import {
  agentBriefInputSchema, colorSchema, createIssueInput, createProjectInput, idSchema, PROJECT_HEALTH, RELATION_TYPES,
  STATUS_CATEGORIES, type Permission,
} from '@yg/domain';
import { z } from 'zod';

export const workspace = { workspaceId: idSchema };
const issue = { ...workspace, issueId: idSchema };
const project = { ...workspace, projectId: idSchema };
const milestone = { ...project, milestoneId: idSchema };
const team = { ...workspace, teamId: idSchema };
const document = { ...workspace, documentId: idSchema };
const limit = z.number().int().min(1).max(100).default(50);
const page = { limit, cursor: z.string().max(200).optional() };
const date = z.iso.date();
const version = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1);
const confirm = z.literal(true).describe('Explicit confirmation from the user');
const queryText = z.string().trim().min(2).max(100);

export const projectCreate = createProjectInput.extend({
  key: z.string().trim().min(1).max(20).nullable().default(null),
  icon: z.string().max(100).nullable().default(null),
  health: z.enum(PROJECT_HEALTH).default('none'),
  memberIds: z.array(idSchema).max(200).default([]),
  startDate: date.nullable().default(null),
  targetDate: date.nullable().default(null),
  color: colorSchema.default('#2D72BD'),
}).strict();
function patchShape<S extends z.ZodRawShape>(shape: S) {
  type WithoutDefaults = { [K in keyof S]: S[K] extends z.ZodDefault<infer Inner> ? Inner : S[K] };
  const fields = Object.fromEntries(Object.entries(shape).map(([key, field]) =>
    [key, field instanceof z.ZodDefault ? field.unwrap() : field]));
  return z.strictObject(fields as WithoutDefaults).partial();
}

export const issueUpdate = patchShape(createIssueInput.omit({ teamId: true, draft: true }).shape)
  .extend({ sortOrder: z.string().min(1).max(64).optional() });
export const projectUpdate = patchShape(projectCreate.shape);
export const milestoneCreate = z.strictObject({
  name: z.string().trim().min(1).max(120),
  targetDate: date.nullable().default(null),
  position: z.number().int().min(0).max(1_000_000).default(0),
});
export const milestoneUpdate = patchShape(milestoneCreate.shape);
export const documentCreate = z.strictObject({
  title: z.string().trim().min(1).max(255),
  content: z.string().max(500_000).default('').refine((value) => Buffer.byteLength(value) <= 900_000, 'Markdown is too large in UTF-8'),
  icon: z.string().max(100).nullable().default(null),
  parentId: idSchema.nullable().default(null),
  projectId: idSchema.nullable().default(null),
});
export const documentUpdate = patchShape(documentCreate.pick({ title: true, content: true, icon: true }).shape).extend({ version });
export const documentLink = z.strictObject({
  version,
  targetType: z.enum(['issue', 'project']),
  targetId: idSchema,
});

export const agentBriefUpdate = patchShape(agentBriefInputSchema.shape);

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const empty = z.strictObject({});
function route<P extends z.ZodRawShape, Q extends z.ZodRawShape, B extends z.ZodRawShape>(
  method: Method, path: string, description: string, permission: Permission,
  params: P, query: Q, body: z.ZodObject<B>,
) {
  return {
    method, path, description, permission, params: z.strictObject(params), query: z.strictObject(query), body,
    input: z.strictObject({ ...body.shape, ...query, ...params }),
  };
}

export const routes = {
  listWorkspaces: route('GET', '/workspaces', 'List workspaces accessible to the caller', 'workspace.read', {}, {}, empty),
  getWorkspace: route('GET', '/workspaces/{workspaceId}', 'Get workspace information', 'workspace.read', workspace, {}, empty),
  listTeams: route('GET', '/workspaces/{workspaceId}/teams', 'List visible teams', 'workspace.read', workspace, {}, empty),
  listFields: route('GET', '/workspaces/{workspaceId}/fields', 'List active custom field definitions (ids, types, select options, teams) for issue customFields', 'workspace.read', workspace, {}, empty),
  listMembers: route('GET', '/workspaces/{workspaceId}/members', 'List active workspace members', 'members.read', workspace, page, empty),
  listIssues: route('GET', '/workspaces/{workspaceId}/issues', 'Search and filter visible issues', 'issues.read', workspace, {
    ...page, teamId: idSchema.optional(), assigneeId: idSchema.optional(), projectId: idSchema.optional(),
    statusCategory: z.enum(STATUS_CATEGORIES).optional(),
    priority: z.number().int().min(0).max(4).optional(), labelId: idSchema.optional(), q: queryText.optional(),
    dueBefore: date.optional(), includeArchived: z.boolean().optional(),
  }, empty),
  getIssue: route('GET', '/workspaces/{workspaceId}/issues/{issueId}', 'Get issue by ID or identifier', 'issues.read', issue, {}, empty),
  createIssue: route('POST', '/workspaces/{workspaceId}/issues', 'Create an issue', 'issues.create', workspace, {}, createIssueInput.strict()),
  updateIssue: route('PATCH', '/workspaces/{workspaceId}/issues/{issueId}', 'Update issue fields', 'issues.update', issue, {}, issueUpdate),
  createSubtask: route('POST', '/workspaces/{workspaceId}/issues/{issueId}/subtasks', 'Create a subtask in the parent team', 'issues.create', issue, {}, createIssueInput.omit({ teamId: true, parentId: true }).strict()),
  listComments: route('GET', '/workspaces/{workspaceId}/issues/{issueId}/comments', 'List issue comments', 'issues.read', issue, { limit }, empty),
  addComment: route('POST', '/workspaces/{workspaceId}/issues/{issueId}/comments', 'Add an issue comment', 'comments.create', issue, {}, z.strictObject({ body: z.string().trim().min(1).max(20_000) })),
  listActivity: route('GET', '/workspaces/{workspaceId}/issues/{issueId}/activity', 'Get issue history', 'issues.read', issue, { limit }, empty),
  listRelations: route('GET', '/workspaces/{workspaceId}/issues/{issueId}/relations', 'List visible issue relations', 'issues.read', issue, {}, empty),
  addRelation: route('POST', '/workspaces/{workspaceId}/issues/{issueId}/relations', 'Add an issue relation', 'issues.update', issue, {}, z.strictObject({ toIssue: idSchema, type: z.enum(RELATION_TYPES).default('blocks') })),
  listProjects: route('GET', '/workspaces/{workspaceId}/projects', 'List visible projects', 'workspace.read', workspace, page, empty),
  getProject: route('GET', '/workspaces/{workspaceId}/projects/{projectId}', 'Get a visible project', 'workspace.read', project, {}, empty),
  createProject: route('POST', '/workspaces/{workspaceId}/projects', 'Create a project', 'projects.create', workspace, {}, projectCreate),
  updateProject: route('PATCH', '/workspaces/{workspaceId}/projects/{projectId}', 'Update project fields', 'projects.update', project, {}, projectUpdate),
  getProjectProgress: route('GET', '/workspaces/{workspaceId}/projects/{projectId}/progress', 'Get issue counts and status breakdown for a project', 'issues.read', project, {}, empty),
  listMilestones: route('GET', '/workspaces/{workspaceId}/projects/{projectId}/milestones', 'List project milestones', 'workspace.read', project, { limit }, empty),
  getMilestone: route('GET', '/workspaces/{workspaceId}/projects/{projectId}/milestones/{milestoneId}', 'Get a project milestone', 'workspace.read', milestone, {}, empty),
  createMilestone: route('POST', '/workspaces/{workspaceId}/projects/{projectId}/milestones', 'Create a project milestone', 'projects.update', project, {}, milestoneCreate),
  updateMilestone: route('PATCH', '/workspaces/{workspaceId}/projects/{projectId}/milestones/{milestoneId}', 'Update a project milestone', 'projects.update', milestone, {}, milestoneUpdate),
  deleteMilestone: route('DELETE', '/workspaces/{workspaceId}/projects/{projectId}/milestones/{milestoneId}', 'Delete an unused milestone with explicit confirmation', 'projects.update', milestone, {}, z.strictObject({ confirm })),
  searchDocuments: route('GET', '/workspaces/{workspaceId}/documents', 'Search document title and Markdown tokens', 'documents.read', workspace, { ...page, q: queryText }, empty),
  getDocument: route('GET', '/workspaces/{workspaceId}/documents/{documentId}', 'Get a Markdown document', 'documents.read', document, {}, empty),
  createDocument: route('POST', '/workspaces/{workspaceId}/documents', 'Create a Markdown document', 'documents.write', workspace, {}, documentCreate),
  updateDocument: route('PATCH', '/workspaces/{workspaceId}/documents/{documentId}', 'Update a Markdown document at its expected version', 'documents.write', document, {}, documentUpdate),
  linkDocument: route('POST', '/workspaces/{workspaceId}/documents/{documentId}/links', 'Link a document to an issue or project at its expected version', 'documents.write', document, {}, documentLink),
  listBlockers: route('GET', '/workspaces/{workspaceId}/analytics/blockers', 'List open issues blocked by visible open issues', 'issues.read', workspace, { limit }, empty),
  listOverdue: route('GET', '/workspaces/{workspaceId}/analytics/overdue', 'List visible overdue issues', 'issues.read', workspace, { limit }, empty),
  getWorkload: route('GET', '/workspaces/{workspaceId}/analytics/workload', 'Count open issues and sum estimates per assignee', 'issues.read', workspace, { teamId: idSchema.optional() }, empty),
  projectSummary: route('GET', '/workspaces/{workspaceId}/analytics/projects/{projectId}', 'Summarize a visible project and its progress', 'issues.read', project, {}, empty),
  teamProgress: route('GET', '/workspaces/{workspaceId}/analytics/teams/{teamId}', 'Summarize team issue counts by status', 'issues.read', team, {}, empty),
  identifyRisks: route('GET', '/workspaces/{workspaceId}/analytics/risks', 'Find overdue, blocked and stale issues and off-track projects', 'issues.read', workspace, { limit }, empty),
  recentActivity: route('GET', '/workspaces/{workspaceId}/analytics/activity', 'List recent activity on visible issues', 'issues.read', workspace, { limit }, empty),
  mySummary: route('GET', '/workspaces/{workspaceId}/me', 'Summarize the caller’s open, overdue and due-this-week issues', 'issues.read', workspace, {}, empty),
  getAgentBrief: route('GET', '/workspaces/{workspaceId}/issues/{issueId}/agent-brief', 'Get the agent brief (the agent-ready task spec: goal, acceptance criteria, context, test plan, repository, device, developer) and what it still needs before an agent can start', 'issues.read', issue, {}, empty),
  updateAgentBrief: route('PATCH', '/workspaces/{workspaceId}/issues/{issueId}/agent-brief', 'Write agent brief fields for an issue (only the fields you pass change). Use list_agent_targets for repository and device ids', 'issues.update', issue, {}, agentBriefUpdate),
  startAgentRun: route('POST', '/workspaces/{workspaceId}/issues/{issueId}/agent-runs', 'Send an issue with a ready agent brief to a coding agent on a registered device. When called by an agent it is held until the user approves it under Agent runs in Brainiac', 'agents.run', issue, {}, z.strictObject({ deviceId: idSchema.nullable().optional().describe('Pin a device; omit to use the brief’s device or any free one') })),
  listAgentRuns: route('GET', '/workspaces/{workspaceId}/agent-runs', 'List recent agent runs with status, branch, PR and preview links (optionally for one issue)', 'issues.read', workspace, { issueId: idSchema.optional(), limit }, empty),
  listAgentTargets: route('GET', '/workspaces/{workspaceId}/agent-targets', 'List the repositories and devices coding agents can run on', 'issues.read', workspace, {}, empty),
  me: route('GET', '/me', 'Get the authenticated identity', 'workspace.read', {}, {}, empty),
};

export type Operation = keyof typeof routes;
export type OperationInput<K extends Operation> = z.output<(typeof routes)[K]['input']>;
export type Result = { data: unknown; nextCursor?: string };
export type YgClient = { [K in Operation]: (args: OperationInput<K>) => Promise<Result> };

export function operationEntries() {
  return Object.entries(routes) as [Operation, (typeof routes)[Operation]][];
}
