/** Firestore through the service account, for moving a PC's existing data. */
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { Timestamp as RemoteTimestamp } from 'firebase-admin/firestore';
import { Timestamp } from '@yg/localdb/values';
import type { CloudConfig } from './config.js';

type Firebase = NonNullable<CloudConfig['firebase']>;

export const adminApp = (config: Firebase): App => {
  const account = config.serviceAccount;
  if (!account) throw new Error('No service account key');
  return getApps()[0] ?? initializeApp({
    projectId: config.web.projectId,
    credential: cert({ projectId: account.project_id, clientEmail: account.client_email, privateKey: account.private_key }),
  });
};

/** Firestore has no arrays inside arrays, so those are wrapped. */
export function toRemote(v: unknown, inArray = false): unknown {
  if (v instanceof Timestamp) return RemoteTimestamp.fromMillis(v.toMillis());
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v)) {
    const items = v.map((x) => toRemote(x, true));
    return inArray ? { $array: items } : items;
  }
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toRemote(x)]));
  return v;
}
