/** The `github` callable: sign in, list repositories, sign out. */
import { githubActionSchema } from '@yg/domain';
import { auth, REGION } from '../core/admin.js';
import { authorize } from '../core/authz.js';
import { parse, toHttpsError } from '../core/errors.js';
import { rateLimit } from '../core/ratelimit.js';
import { HttpsError, onCall } from '../platform/https.js';
import { disconnectGithub, githubStatus, pollGithubSignIn, startGithubSignIn } from './connect.js';
import { listGithubRepos } from './repos.js';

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
    await authorize({ uid, email, via: 'web' }, ws, 'agents.manage');
    switch (input.action) {
      case 'status': return await githubStatus(ws);
      case 'start': return await startGithubSignIn(ws, input.clientId);
      case 'poll': return await pollGithubSignIn(ws);
      case 'repos': return await listGithubRepos(ws);
      case 'disconnect': await disconnectGithub(ws); return { ok: true };
    }
  } catch (e) {
    throw toHttpsError(e);
  }
});
