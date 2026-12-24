import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { OAUTH_SCOPES } from '@brainiac/domain';
import { createBrainiacServer } from '@brainiac/mcp';
import { onRequest, type Request, type Response } from '../platform/https.js';
import { allowedOrigins, authenticate, rateIdentity } from '../api/auth.js';
import { mcpClient } from '../api/operations.js';
import { REGION } from '../core/admin.js';
import { authorize, loadWorkspaceContext } from '../core/authz.js';
import { AppError, HTTP_STATUS } from '../core/errors.js';
import { rateLimit, rateLimitClient, recordAuthFailure } from '../core/ratelimit.js';
import { ISSUER, isOAuthAccessToken, oauthHttp, verifyOAuthAccessToken } from '../oauth/server.js';

const origin = ISSUER;
const metadata = '/.well-known/oauth-protected-resource';

export async function mcpHandler(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  const readOnly = req.path === '/mcp/readonly' || req.path === `${metadata}/mcp/readonly`;
  const endpoint = readOnly ? '/mcp/readonly' : '/mcp';
  const metadataUrl = `${origin}${metadata}${endpoint}`;
  try {
    if (await oauthHttp(req, res)) return;
    const requestOrigin = req.get('Origin');
    if (requestOrigin && !allowedOrigins.has(requestOrigin)) throw new AppError('permission-denied', 'Origin is not allowed');
    if ([metadata, `${metadata}/mcp`, `${metadata}/mcp/readonly`].includes(req.path) && req.method === 'GET') {
      res.json({
        resource: `${origin}${endpoint}`, resource_name: 'Brainiac MCP',
        authorization_servers: [ISSUER],
        // OAuth clients may request these; personal access tokens may also carry `admin`.
        scopes_supported: readOnly ? ['read'] : OAUTH_SCOPES,
        bearer_methods_supported: ['header'],
      });
      return;
    }
    if (!['/mcp', '/mcp/readonly'].includes(req.path)) throw new AppError('not-found', 'Route not found');
    await rateLimitClient(req);
    const authorization = req.get('Authorization');
    const verify = isOAuthAccessToken(authorization)
      ? verifyOAuthAccessToken(authorization, `${origin}${endpoint}`)
      : authenticate(authorization, 'mcp');
    const actor = await verify.catch(async (error: unknown) => {
      if (error instanceof AppError && error.code === 'unauthenticated') await recordAuthFailure(req);
      throw error;
    });
    await rateLimit(`mcp:${rateIdentity(actor)}`, 120, 60_000);
    // Verification checks the token and account. Establish active membership before tool discovery.
    const workspaceId = actor.token!.workspaceId;
    if (readOnly) await authorize(actor, workspaceId, 'workspace.read');
    else await loadWorkspaceContext(actor, workspaceId);
    const handler = createMcpHandler(() => createBrainiacServer(mcpClient(actor), readOnly));
    try {
      await toNodeHandler(handler)(req, res, req.method === 'POST' ? req.body : undefined);
    } finally {
      await handler.close();
    }
  } catch (error) {
    if (res.headersSent) return;
    const failure = error instanceof AppError ? error : new AppError('internal', 'Internal error');
    if (failure.code === 'unauthenticated') res.set('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl}", scope="read"`);
    if (failure.code === 'resource-exhausted') res.set('Retry-After', '60');
    res.status(HTTP_STATUS[failure.code]).json({ error: { code: failure.code, message: failure.message, details: null } });
  }
}

export const mcp = onRequest({ region: REGION, maxInstances: 3 }, mcpHandler);
