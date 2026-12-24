import type { TransferAction, WorkflowAction, ProjectAccess, AgentAction, CreateWorkspaceInput, DashboardWorkspace, GithubAction, Role, TokenScope, StatusAction } from '@brainiac/domain';
import { postJson } from './local';

function call<I, O>(name: string) {
  return async (input: I): Promise<O> => ((await postJson(`/callable/${name}`, { data: input })) as { result: O }).result;
}

export const api = {
  createWorkspace: call<Partial<CreateWorkspaceInput>, { workspaceId: string; teamId: string }>('createWorkspace'),
  setWorkspacePaused: call<{ workspaceId: string; paused: boolean }, { ok: true }>('setWorkspacePaused'),
  createTeam: call<{ workspaceId: string; name: string; key: string; private: boolean }, { teamId: string }>('createTeam'),
  createInvite: call<{ workspaceId: string; email: string; role: Exclude<Role, 'owner'>; teamIds?: string[]; projectAccess?: ProjectAccess; projectIds?: string[] }, { inviteId: string; existing: boolean; emailed?: boolean }>('createInvite'),
  declineInvite: call<{ workspaceId: string; inviteId: string }, { ok: true }>('declineInvite'),
  setTeamMember: call<{ workspaceId: string; teamId: string; userId: string; member: boolean }, { ok: true }>('setTeamMember'),
  myDashboard: call<void, { workspaces: DashboardWorkspace[] }>('myDashboard'),
  deleteWorkspace: call<{ workspaceId: string; confirmSlug: string }, { ok: true }>('deleteWorkspace'),
  revokeInvite: call<{ workspaceId: string; inviteId: string }, { ok: true }>('revokeInvite'),
  listMyInvites: call<void, { workspaceId: string; inviteId: string; workspaceName: string; role: Role }[]>('listMyInvites'),
  acceptInvite: call<{ workspaceId: string; inviteId: string }, { workspaceId: string; alreadyMember: boolean }>('acceptInvite'),
  updateMember: call<{ workspaceId: string; userId: string; role?: Role; teamIds?: string[]; deactivated?: boolean; projectAccess?: ProjectAccess; projectIds?: string[] }, { ok: true }>('updateMember'),
  leaveWorkspace: call<{ workspaceId: string }, { ok: true }>('leaveWorkspace'),
  createApiToken: call<{ workspaceId: string; name: string; scopes: TokenScope[]; expiresInDays: number | null }, { tokenId: string; token: string }>('createApiToken'),
  oauthRequestInfo: call<{ requestId: string }, { clientName: string; clientId: string; clientHost: string; redirectUri: string; redirectHost: string; loopback: boolean; scopes: string[]; readOnly: boolean; expiresAt: number }>('oauthRequestInfo'),
  oauthDecide: call<{ requestId: string; approve: boolean; workspaceId?: string }, { redirectTo: string }>('oauthDecide'),
  listOAuthGrants: call<{ workspaceId: string }, { id: string; clientName: string; clientHost: string; scopes: string[]; readOnly: boolean; createdAt: number; lastUsedAt: number | null }[]>('listOAuthGrants'),
  revokeOAuthGrant: call<{ workspaceId: string; grantId: string }, { ok: true }>('revokeOAuthGrant'),
  createAttachmentUpload: call<{ workspaceId: string; issueId: string; name: string; size: number }, { attachment: { id: string }; bucket: string; path: string; expiresAt: number; metadata: { contentType: string; contentDisposition: string } }>('createAttachmentUpload'),
  deleteStatus: call<{ workspaceId: string; statusId: string; replacementId: string }, { moved: number; done: boolean }>('deleteStatus'),
  resolveApproval: call<{ approvalId: string; approve: boolean }, { status: 'approved' | 'denied' }>('resolveApproval'),
  revokeApiToken: call<{ workspaceId: string; tokenId: string }, { ok: true }>('revokeApiToken'),
  statuses: call<StatusAction, { ok: true }>('statuses'),
  github: call<GithubAction, unknown>('github'),
  /** Agent runs: devices, repositories, briefs, start / cancel (docs/AGENT_RUNS.md). */
  agents: call<AgentAction, unknown>('agents'),
  /** Scheduled project reports (workflows). Reads go straight to the database. */
  workflows: call<WorkflowAction, unknown>('workflows'),
  /** Moving a project to another workspace (packages/domain/src/transfer.ts). */
  transfers: call<TransferAction, unknown>('transfers'),
};

export function errorMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const m = String((e as { message: string }).message);
    return m || 'Something went wrong';
  }
  return 'Something went wrong';
}
