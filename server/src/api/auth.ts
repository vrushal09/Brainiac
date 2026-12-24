import { LEGACY } from '@brainiac/domain';
import { auth } from '../core/admin.js';
import type { Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { verifyApiToken } from '../services/workspaces.js';

const PORT = Number(process.env.BRAINIAC_PORT) || 47100;
export const allowedOrigins = new Set([
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  // `npm run dev`: Vite serves the page and forwards here.
  ...(process.argv.includes('--dev') ? ['http://localhost:5173', 'http://127.0.0.1:5173'] : []),
]);

export async function authenticate(authorization: string | undefined, via: 'api' | 'mcp', recordTokenUsage = true): Promise<Actor> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(authorization ?? '')?.[1];
  if (!bearer) throw new AppError('unauthenticated', 'Bearer token required');
  // OAuth access tokens are audience-bound to the MCP endpoints; the REST API never accepts them.
  if (/^(?:bro|brr|ygo|ygr)_/.test(bearer)) throw new AppError('unauthenticated', 'This token is only valid for the MCP endpoint');
  if (bearer.startsWith('brp_') || bearer.startsWith(LEGACY.apiToken) || via === 'mcp') return verifyApiToken(bearer, via, recordTokenUsage);
  try {
    const token = await auth.verifyIdToken(bearer, true);
    return { uid: token.uid, email: token.email ?? null, via };
  } catch {
    throw new AppError('unauthenticated', 'Invalid or expired token');
  }
}

export function rateIdentity(actor: Actor) {
  return actor.token ? `token:${actor.token.workspaceId}:${actor.token.id}` : `user:${actor.uid}`;
}
