/**
 * Callable functions for the web app. Each wraps a transport-neutral service with:
 * auth check → Actor → rate limit → service (which authorizes) → error mapping.
 */
import { onCall, HttpsError, type CallableRequest } from '../platform/https.js';
import { auth, REGION } from '../core/admin.js';
import type { Actor } from '../core/authz.js';
import { toHttpsError } from '../core/errors.js';
import { rateLimit } from '../core/ratelimit.js';
import * as wsSvc from '../services/workspaces.js';
import { resolveApproval as resolveApprovalSvc } from '../mcp/approvals.js';
import { changeStatuses, deleteStatus as deleteStatusSvc } from '../services/workflow.js';
import * as oauthSvc from '../oauth/server.js';
import { deleteWorkspace as deleteWorkspaceSvc } from '../services/workspace-delete.js';
import * as dashboardSvc from '../services/dashboard.js';
import { agentAction } from '../services/agents.js';
import { workflowAction } from '../services/workflows.js';
import { transfers as transfersSvc } from '../services/transfers.js';

import { createAttachmentUpload as createAttachmentUploadSvc } from '../services/attachments.js';

const opts = { region: REGION, maxInstances: 3, enforceAppCheck: false } as const;

async function actorOf(req: CallableRequest): Promise<Actor> {
  const raw = /^Bearer ([^\s,]+)$/i.exec(req.rawRequest.get('Authorization') ?? '')?.[1];
  if (!req.auth || !raw) throw new HttpsError('unauthenticated', 'Sign in required');
  try {
    const token = await auth.verifyIdToken(raw, true);
    return { uid: token.uid, email: token.email ?? null, via: 'web' };
  } catch {
    throw new HttpsError('unauthenticated', 'Invalid or expired session');
  }
}

function callable<T>(name: string, limitPerMin: number, fn: (actor: Actor, data: unknown) => Promise<T>, extra: { timeoutSeconds?: number; memory?: '512MiB' | '1GiB'; secrets?: string[] } = {}) {
  return onCall({ ...opts, ...extra }, async (req) => {
    try {
      const actor = await actorOf(req);
      await rateLimit(`call:${name}:${actor.uid}`, limitPerMin, 60_000);
      return await fn(actor, req.data);
    } catch (e) {
      throw toHttpsError(e);
    }
  });
}

export const createAttachmentUpload = callable('createAttachmentUpload', 20, createAttachmentUploadSvc);
export const createWorkspace = callable('createWorkspace', 5, wsSvc.createWorkspace);
export const setWorkspacePaused = callable('setWorkspacePaused', 10, wsSvc.setWorkspacePaused);
export const createTeam = callable('createTeam', 10, wsSvc.createTeam);
export const createInvite = callable('createInvite', 30, wsSvc.createInvite);
export const revokeInvite = callable('revokeInvite', 30, wsSvc.revokeInvite);
export const listMyInvites = callable('listMyInvites', 30, async (actor, data) => {
  if ((data as { page?: boolean } | null)?.page === true) return wsSvc.listMyInvitesPage(actor, data);
  return wsSvc.listMyInvites(actor);
});
export const oauthRequestInfo = callable('oauthRequestInfo', 30, oauthSvc.oauthRequestInfo);
export const oauthDecide = callable('oauthDecide', 10, oauthSvc.oauthDecide);
export const listOAuthGrants = callable('listOAuthGrants', 30, oauthSvc.listOAuthGrants);
export const revokeOAuthGrant = callable('revokeOAuthGrant', 20, oauthSvc.revokeOAuthGrant);
export const deleteStatus = callable('deleteStatus', 20, deleteStatusSvc);
export const statuses = callable('statuses', 60, changeStatuses);
export const resolveApproval = callable('resolveApproval', 30, resolveApprovalSvc);
export const acceptInvite = callable('acceptInvite', 10, wsSvc.acceptInvite);
export const updateMember = callable('updateMember', 30, wsSvc.updateMember);
export const leaveWorkspace = callable('leaveWorkspace', 5, wsSvc.leaveWorkspace);
export const createApiToken = callable('createApiToken', 10, wsSvc.createApiToken);
export const revokeApiToken = callable('revokeApiToken', 30, wsSvc.revokeApiToken);
export const setTeamMember = callable('setTeamMember', 60, wsSvc.setTeamMember);
export const deleteWorkspace = callable('deleteWorkspace', 3, deleteWorkspaceSvc, { timeoutSeconds: 540, memory: '1GiB' });
export const myDashboard = callable('myDashboard', 30, (actor) => dashboardSvc.myDashboard(actor));
export const declineInvite = callable('declineInvite', 10, wsSvc.declineInvite);
export const agents = callable('agents', 60, agentAction);
export const workflows = callable('workflows', 30, workflowAction);
export const transfers = callable('transfers', 120, transfersSvc, { timeoutSeconds: 540 });
