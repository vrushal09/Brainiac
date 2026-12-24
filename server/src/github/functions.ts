/** The `github` callable: connect, list repositories, check access, disconnect. */
import { githubActionSchema } from '@brainiac/domain';
import { auth, REGION } from '../core/admin.js';
import { authorize } from '../core/authz.js';
import { parse, toHttpsError } from '../core/errors.js';
import { rateLimit } from '../core/ratelimit.js';
import { HttpsError, onCall } from '../platform/https.js';
import { connectGithub, disconnectGithub, githubStatus } from './connect.js';
import { syncWorkspaceGithubIssues } from './issues.js';
import { listGithubRepos, repositoryAccess } from './repos.js';

export const github = onCall({ region: REGION, maxInstances: 3 }, async (req) => {
  const raw = /^Bearer ([^\s,]+)$/i.exec(req.rawRequest.get('Authorization') ?? '')?.[1];
  if (!req.auth || !raw) throw new HttpsError('unauthenticated', 'Sign in required');
  let uid: string;
  let email: string | null;
  try {
    const token = await auth.verifyIdToken(raw, true);
    uid = token.uid;
    email = token.email ?? null;
  } catch {
    throw new HttpsError('unauthenticated', 'Invalid or expired session');
  }
  try {
    await rateLimit(`call:github:${uid}`, 60, 60_000);
    const input = parse(githubActionSchema, req.data);
    const ws = input.workspaceId;
    // The sign-in is the person's own; listing repositories to add them is for those who manage agents.
    const perm = input.action === 'repos' ? 'agents.manage' : input.action === 'syncIssues' ? 'issues.create' : 'workspace.read';
    await authorize({ uid, email, via: 'web' }, ws, perm);
    switch (input.action) {
      case 'status': return await githubStatus();
      case 'connect': {
        const result = await connectGithub(input.action === 'connect' ? input.token : undefined);
        if (result.login) {
          void syncWorkspaceGithubIssues(ws, uid).catch((e: unknown) =>
            console.warn('Initial GitHub issue sync failed', e instanceof Error ? e.message : e),
          );
        }
        return result;
      }
      case 'repos': return await listGithubRepos();
      case 'access': return await repositoryAccess(input.repoUrls);
      case 'syncIssues': return await syncWorkspaceGithubIssues(ws, uid, input.teamId, { full: true });
      case 'disconnect': await disconnectGithub(); return { ok: true };
    }
  } catch (e) {
    throw toHttpsError(e);
  }
});
