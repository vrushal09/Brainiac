/** database locations for integrations. Everything under `_server` is denied to clients by the rules. */
import type { Integration, SyncSnapshot } from '@yg/domain';
import { db, collectionRef } from '../core/admin.js';
import type { Sealed } from './crypto.js';

export const integrationsCol = (ws: string) => db.collection(`workspaces/${ws}/integrations`);
export const integrationRef = (ws: string, id: string) => integrationsCol(ws).doc(id);
/** Sealed API key and webhook secrets. */
export const secretRef = (integrationId: string) => db.doc(`_server/integrationSecrets/items/${integrationId}`);
/** Cached remote users (for email matching). */
export const metaRef = (integrationId: string) => db.doc(`_server/integrationMeta/items/${integrationId}`);
/** Index of all integrations, so the scheduler needs no collection-group index. */
export const registry = collectionRef('_server/integrationRegistry/items');
export const cursorRef = (integrationId: string, linkId: string) => db.doc(`_server/integrationCursors/items/${integrationId}_${linkId}`);
/** Per-issue sync state: snapshot, comment map, lease lock and pending work. */
export const syncStates = collectionRef('_server/integrationSync/items');
export const syncStateRef = (ws: string, issueId: string) => syncStates.doc(`${ws}__${issueId}`);
/** Webhook deliveries waiting to be processed (written by the hook endpoint, drained by a trigger). */
export const inbox = collectionRef('_server/integrationInbox/items');

/** OAuth: pending "Connect with …" attempts (10 minutes; single-use). */
export const oauthStates = collectionRef('_server/integrationOAuth/items');

/** OAuth tokens (sealed as JSON). */
/** installationId (Plane app install): the token is renewed with it instead of a refresh token. */
export interface TokenSet { access: string; refresh: string | null; expiresAt: number; installationId?: string }

export interface StoredSecret {
  workspaceId: string;
  /** Pasted API key (auth = key). */
  apiKey?: Sealed;
  /** OAuth tokens (auth = oauth), refreshed automatically before they expire. */
  oauth?: Sealed;
  /** Lease while one process refreshes the OAuth tokens. */
  refreshLockUntil?: number;
  /** key = linkId (Linear) or "workspace" (Plane). */
  webhooks: Record<string, { id: string; secret: Sealed }>;
}

export interface StoredCursor { since: number; page: string | null; maxSeen: number; commentsSince: number }

export interface CommentState { r: string; l: string; rh: string }

export interface SyncState {
  workspaceId: string;
  issueId: string;
  integrationId: string;
  linkId: string;
  remoteId: string | null;
  /** True once the remote item is known to exist (created or imported). */
  linked: boolean;
  snapshot: SyncSnapshot | null;
  remoteUpdatedAt: number;
  comments: Record<string, CommentState>;
  lockUntil: number;
  lockId: string | null;
  needs: { push?: boolean; pull?: boolean; comments?: boolean };
  pending: boolean;
  retryAt: number;
  attempts: number;
  lastError: string | null;
  updatedAt: number;
}

export type StoredIntegration = Integration;
