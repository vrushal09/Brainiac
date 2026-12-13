/** Firestore as the cloud copy: each local document is stored under the same path. */
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp as RemoteTimestamp } from 'firebase-admin/firestore';
import { Timestamp } from '@yg/localdb/values';
import type { DocumentData } from '@yg/localdb/values';
import type { CloudConfig } from './config.js';
import type { Remote } from './sync.js';

type Firebase = NonNullable<CloudConfig['firebase']>;

export const adminApp = (config: Firebase): App => {
  const account = config.serviceAccount;
  if (!account) throw new Error('No service account in team mode');
  return getApps()[0] ?? initializeApp({
    projectId: config.web.projectId,
    credential: cert({ projectId: account.project_id, clientEmail: account.client_email, privateKey: account.private_key }),
  });
};

export const verifyGoogleToken = (config: Firebase, idToken: string) => getAuth(adminApp(config)).verifyIdToken(idToken);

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

export function fromRemote(v: unknown): unknown {
  if (v instanceof RemoteTimestamp) return Timestamp.fromMillis(v.toMillis());
  if (Array.isArray(v)) return v.map(fromRemote);
  if (v !== null && typeof v === 'object') {
    const wrapped = (v as { $array?: unknown[] }).$array;
    if (Array.isArray(wrapped)) return wrapped.map(fromRemote);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromRemote(x)]));
  }
  return v;
}

/** The collection names in use, so everything can be read back without listing documents one by one. */
const INDEX = '_vbot/index';

export function firestoreRemote(config: Firebase): Remote {
  const db = getFirestore(adminApp(config));
  const groups = new Set<string>();
  const groupOf = (path: string) => path.split('/').at(-2)!;
  return {
    id: config.web.projectId,
    async write(changes) {
      const added = [...new Set(changes.filter((c) => c.data).map((c) => groupOf(c.path)))].filter((g) => !groups.has(g));
      if (added.length) {
        await db.doc(INDEX).set({ groups: FieldValue.arrayUnion(...added) }, { merge: true });
        added.forEach((g) => groups.add(g));
      }
      // One writer call each, so a document Firestore refuses (over 1 MiB) does not hold up the rest.
      const writer = db.bulkWriter();
      writer.onWriteError((e) => e.failedAttempts < 3);
      const failed: string[] = [];
      for (const { path, data } of changes) {
        const done = data ? writer.set(db.doc(path), toRemote(data) as DocumentData) : writer.delete(db.doc(path));
        done.catch((e: unknown) => { failed.push(path); console.error(`Not copied to Firestore: ${path}`, e); });
      }
      await writer.close();
      return failed;
    },
    async readAll() {
      const names = ((await db.doc(INDEX).get()).get('groups') as string[] | undefined) ?? [];
      const found = await Promise.all(names.map((g) => db.collectionGroup(g).get()));
      return found.flatMap((snap) => snap.docs.map((d) => ({
        path: d.ref.path,
        data: fromRemote(d.data()) as DocumentData,
        ctime: d.createTime.toMillis(),
        mtime: d.updateTime.toMillis(),
      })));
    },
  };
}
