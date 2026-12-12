import { agentBriefInputSchema, type Issue } from '@yg/domain';
import { routes, YgError, type Operation, type Result, type YgClient } from '@yg/mcp';
import { audit } from '../core/audit.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import * as agents from '../services/agents.js';
import * as analytics from '../services/analytics.js';
import * as docs from '../services/documents.js';
import * as issues from '../services/issues.js';
import * as projects from '../services/projects.js';
import * as teams from '../services/teams.js';
import * as workflow from '../services/workflow.js';
import { requireApproval } from '../mcp/approvals.js';
import { withOpaqueCursors } from './cursors.js';
import { createSubtask, createVisibleIssue, listVisibleIssues, listVisibleRelations, patchIssue, visibleIssue } from './issue-access.js';

const data = (data: unknown): Result => ({ data });
function page<T>({ items, nextCursor }: { items: T[]; nextCursor?: string }): Result {
  return nextCursor ? { data: items, nextCursor } : { data: items };
}

async function scopedIssue(actor: Actor, workspaceId: string, issueId: string, permission: 'issues.read' | 'comments.create' | 'issues.update') {
  const ctx = await authorize(actor, workspaceId, permission);
  return (await visibleIssue(ctx, issueId)).issue;
}

async function issueMutation(actor: Actor, workspaceId: string, action: string, input: Promise<Issue>) {
  const issue = await input;
  await audit(workspaceId, actor, action, 'issue', issue.id);
  return data(issues.serializeIssue(issue));
}

export function serviceClient(actor: Actor): YgClient {
  return withOpaqueCursors(actor, positionalClient(actor));
}

function positionalClient(actor: Actor): YgClient {
  return {
    listWorkspaces: async () => data(await teams.listWorkspaces(actor)),
    listTeams: async ({ workspaceId }) => data(await teams.listTeams(actor, workspaceId)),
    listFields: async ({ workspaceId }) => data(await workflow.listFields(actor, workspaceId)),
    getWorkspace: async ({ workspaceId }) => data(await teams.getWorkspace(actor, workspaceId)),
    listMembers: async ({ workspaceId, limit, cursor }) => page(await teams.listMembers(actor, workspaceId, limit, cursor)),
    listIssues: async (arg) => {
      const result = await listVisibleIssues(actor, arg);
      return page({ items: result.items.map(issues.serializeIssue), nextCursor: result.nextCursor });
    },
    getIssue: async ({ workspaceId, issueId }) => data(issues.serializeIssue(await scopedIssue(actor, workspaceId, issueId, 'issues.read'))),
    createIssue: async ({ workspaceId, ...body }) => issueMutation(actor, workspaceId, 'issue.created', createVisibleIssue(actor, workspaceId, body)),
    updateIssue: async (arg) => issueMutation(actor, arg.workspaceId, 'issue.updated', patchIssue(actor, arg)),
    createSubtask: async (arg) => issueMutation(actor, arg.workspaceId, 'issue.created', createSubtask(actor, arg)),
    listComments: async ({ workspaceId, issueId, limit }) => {
      const issue = await scopedIssue(actor, workspaceId, issueId, 'issues.read');
      return data(await issues.listComments(actor, workspaceId, issue.id, limit));
    },
    addComment: async ({ workspaceId, issueId, body }) => {
      const issue = await scopedIssue(actor, workspaceId, issueId, 'comments.create');
      const comment = await issues.addComment(actor, workspaceId, { issueId: issue.id, body });
      await audit(workspaceId, actor, 'comment.created', 'issue', issue.id);
      return data(comment);
    },
    listActivity: async ({ workspaceId, issueId, limit }) => {
      const issue = await scopedIssue(actor, workspaceId, issueId, 'issues.read');
      return data(await issues.listActivity(actor, workspaceId, issue.id, limit));
    },
    listRelations: async ({ workspaceId, issueId }) => data(await listVisibleRelations(actor, workspaceId, issueId)),
    addRelation: async ({ workspaceId, issueId, toIssue, type }) => {
      const ctx = await authorize(actor, workspaceId, 'issues.update');
      const [from, to] = await Promise.all([visibleIssue(ctx, issueId), visibleIssue(ctx, toIssue)]);
      const relation = await issues.addRelation(actor, workspaceId, { fromIssue: from.issue.id, toIssue: to.issue.id, type });
      await audit(workspaceId, actor, 'relation.created', 'issue', from.issue.id);
      return data(relation);
    },
    listProjects: async ({ workspaceId, limit, cursor }) => page(await projects.listProjects(actor, workspaceId, limit, cursor)),
    getProject: async ({ workspaceId, projectId }) => data(await projects.getProject(actor, workspaceId, projectId)),
    createProject: async ({ workspaceId, ...body }) => data(await projects.createProject(actor, workspaceId, body)),
    updateProject: async ({ workspaceId, projectId, ...body }) => data(await projects.updateProject(actor, workspaceId, projectId, body)),
    getProjectProgress: async ({ workspaceId, projectId }) => data(await analytics.projectProgress(actor, workspaceId, projectId)),
    listMilestones: async ({ workspaceId, projectId, limit }) => data(await projects.listMilestones(actor, workspaceId, projectId, limit)),
    getMilestone: async ({ workspaceId, projectId, milestoneId }) => data(await projects.getMilestone(actor, workspaceId, projectId, milestoneId)),
    createMilestone: async ({ workspaceId, projectId, ...body }) => data(await projects.createMilestone(actor, workspaceId, projectId, body)),
    updateMilestone: async ({ workspaceId, projectId, milestoneId, ...body }) => data(await projects.updateMilestone(actor, workspaceId, projectId, milestoneId, body)),
    deleteMilestone: async ({ workspaceId, projectId, milestoneId, confirm }) => data(await projects.deleteMilestone(actor, workspaceId, projectId, milestoneId, confirm)),
    searchDocuments: async ({ workspaceId, q, limit, cursor }) => page(await docs.searchDocuments(actor, workspaceId, q, limit, cursor)),
    getDocument: async ({ workspaceId, documentId }) => data(await docs.getDocument(actor, workspaceId, documentId)),
    createDocument: async ({ workspaceId, ...body }) => data(await docs.createDocument(actor, workspaceId, body)),
    updateDocument: async ({ workspaceId, documentId, ...body }) => data(await docs.updateDocument(actor, workspaceId, documentId, body)),
    linkDocument: async ({ workspaceId, documentId, ...body }) => data(await docs.linkDocument(actor, workspaceId, documentId, body)),
    listBlockers: async ({ workspaceId, limit }) => data(await analytics.listBlockers(actor, workspaceId, limit)),
    listOverdue: async ({ workspaceId, limit }) => data(await analytics.listOverdue(actor, workspaceId, limit)),
    getWorkload: async ({ workspaceId, teamId }) => data(await analytics.getWorkload(actor, workspaceId, teamId)),
    projectSummary: async ({ workspaceId, projectId }) => data(await analytics.projectSummary(actor, workspaceId, projectId)),
    teamProgress: async ({ workspaceId, teamId }) => data(await analytics.teamProgress(actor, workspaceId, teamId)),
    identifyRisks: async ({ workspaceId, limit }) => data(await analytics.identifyRisks(actor, workspaceId, limit)),
    recentActivity: async ({ workspaceId, limit }) => data(await analytics.recentActivity(actor, workspaceId, limit)),
    mySummary: async ({ workspaceId }) => data(await analytics.mySummary(actor, workspaceId)),
    getAgentBrief: async ({ workspaceId, issueId }) => {
      const issue = await scopedIssue(actor, workspaceId, issueId, 'issues.read');
      return data(await agents.getBrief(actor, workspaceId, issue.id));
    },
    updateAgentBrief: async ({ workspaceId, issueId, ...fields }) => {
      const issue = await scopedIssue(actor, workspaceId, issueId, 'issues.update');
      const { readiness: _readiness, activeRunId: _active, lastRunId: _last, identifier: _identifier, issueId: _id, ...current } = await agents.getBrief(actor, workspaceId, issue.id);
      const brief = agentBriefInputSchema.parse({ ...current, ...fields });
      await agents.saveBrief(actor, workspaceId, issue.id, brief);
      return data(await agents.getBrief(actor, workspaceId, issue.id));
    },
    startAgentRun: async ({ workspaceId, issueId, deviceId }) => {
      const issue = await scopedIssue(actor, workspaceId, issueId, 'issues.read');
      return data(await agents.startRun(actor, workspaceId, issue.id, deviceId, actor.via === 'mcp' ? 'mcp' : 'api'));
    },
    listAgentRuns: async ({ workspaceId, issueId, limit }) => {
      const id = issueId ? (await scopedIssue(actor, workspaceId, issueId, 'issues.read')).id : undefined;
      return data(await agents.listRuns(actor, workspaceId, { issueId: id, limit }));
    },
    listAgentTargets: async ({ workspaceId }) => data(await agents.listAgentTargets(actor, workspaceId)),
    me: async () => {
      if (actor.token) await authorize(actor, actor.token.workspaceId, 'workspace.read');
      return data({ userId: actor.uid, email: actor.email, workspaceId: actor.token?.workspaceId ?? null, scopes: actor.token?.scopes ?? null });
    },
  };
}

export function mcpClient(actor: Actor): YgClient {
  const client = serviceClient(actor);
  return new Proxy(client, {
    get<K extends Operation>(target: YgClient, operation: K) {
      const execute = target[operation];
      return async (...args: Parameters<typeof execute>) => {
        try {
          await requireApproval(actor, operation, args[0] as Record<string, unknown> | undefined);
          return await (execute as (...input: typeof args) => Promise<Result>)(...args);
        } catch (error) {
          if (error instanceof AppError) throw new YgError(error.code, error.message);
          console.error('MCP operation failed', operation, error instanceof Error ? error.name : 'UnknownError');
          throw new YgError('internal', 'Internal error');
        }
      };
    },
  });
}

export async function authorizeReplay(actor: Actor, operation: Operation, workspaceId: string, path: Record<string, string>, result: Result) {
  const ctx = await authorize(actor, workspaceId, routes[operation].permission);
  const output = result.data as { id?: string; toIssueId?: string; issueId?: string };
  if (path.issueId) await visibleIssue(ctx, path.issueId);
  if (path.projectId) await projects.visibleProject(ctx, path.projectId);
  if (path.teamId) await teams.visibleTeam(ctx, path.teamId);

  switch (operation) {
    case 'createIssue':
    case 'createSubtask':
      await visibleIssue(ctx, output.id!);
      break;
    case 'addRelation':
      await visibleIssue(ctx, output.toIssueId!);
      break;
    case 'createProject':
      await projects.visibleProject(ctx, output.id!);
      break;
    case 'createMilestone':
    case 'updateMilestone':
      await projects.visibleMilestone(ctx, path.projectId!, output.id!);
      break;
    case 'startAgentRun':
      await agents.listRuns(actor, workspaceId, { issueId: output.issueId, limit: 1 });
      break;
    case 'createDocument':
    case 'updateDocument':
    case 'linkDocument':
      await docs.visibleDocument(ctx, output.id!);
      break;
  }
}
