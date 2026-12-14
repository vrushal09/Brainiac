/** The `github` callable: connect, list repositories, check access, disconnect. */
import { githubActionSchema } from '@yg/domain';
import { auth, REGION } from '../core/admin.js';
import { authorize } from '../core/authz.js';
import { parse, toHttpsError } from '../core/errors.js';
import { rateLimit } from '../core/ratelimit.js';
import { HttpsError, onCall } from '../platform/https.js';
import { connectGithub, disconnectGithub, githubStatus } from './connect.js';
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
    await authorize({ uid, email, via: 'web' }, ws, input.action === 'repos' ? 'agents.manage' : 'workspace.read');
    switch (input.action) {
      case 'status': return await githubStatus();
      case 'connect': return await connectGithub(input.action === 'connect' ? input.token : undefined);
      case 'repos': return await listGithubRepos();
      case 'access': return await repositoryAccess(input.repoUrls);
      case 'disconnect': await disconnectGithub(); return { ok: true };
    }
  } catch (e) {
    throw toHttpsError(e);
  }
});
