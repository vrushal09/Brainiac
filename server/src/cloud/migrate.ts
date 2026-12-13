/**
 * Moves the data already on this PC into Firestore under the signed-in owner's account, using the service account
 * (the rules would refuse old timestamps and bot authors). The local database is only read, and a workspace someone
 * else already has in Firestore is left alone.
 */
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir } from '@yg/localdb/admin';
import { backupDatabase } from '@yg/localdb/backup';
import { Engine } from '@yg/localdb/engine';
import { getFirestore, type Firestore, type DocumentData as RemoteData } from 'firebase-admin/firestore';
import { isShared } from '@yg/localdb/engine';
import type { DocumentData } from '@yg/localdb/values';
import type { Metadata } from '../platform/storage.js';
import type { CloudConfig } from './config.js';
import { adminApp, toRemote } from './firestore.js';
import { firestoreFiles } from './firestore-files.js';
import type { Rest } from './rest.js';

const OWNER = /(?<=^|[_~/])local-owner(?=$|[~/])/g;

/** Every id, path and map key that names the local owner, renamed. */
function rename(value: unknown, uid: string): unknown {
  if (typeof value === 'string') return value.replace(OWNER, uid);
  if (Array.isArray(value)) return value.map((v) => rename(v, uid));
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [rename(k, uid) as string, rename(v, uid)]));
  }
  return value;
}

export interface MigrateInput {
  firestore: Firestore;
  owner: { uid: string; email: string; displayName: string };
  docs: { path: string; data: DocumentData }[];
  files: { meta: Metadata; read(): Promise<Buffer> }[];
}

export async function migrate({ firestore, owner, docs, files }: MigrateInput) {
  const shared = docs.filter((d) => isShared(d.path)).map((d) => {
    const path = rename(d.path, owner.uid) as string;
    let data = rename(d.data, owner.uid) as DocumentData;
    if (path === `users/${owner.uid}` || /^workspaces\/[^/]+\/members\/[^/]+$/.test(path) && path.endsWith(`/${owner.uid}`)) {
      data = { ...data, email: owner.email, displayName: data.displayName || owner.displayName };
    }
    return { path, data };
  });
  const workspaces = shared.map((d) => /^workspaces\/([^/]+)$/.exec(d.path)?.[1]).filter((id): id is string => !!id);
  const skipped: string[] = [];
  for (const id of workspaces) {
    const there = await firestore.doc(`workspaces/${id}`).get();
    // A copy still naming the local owner was mirrored from this PC, so it is replaced.
    if (there.exists && there.get('ownerId') !== 'local-owner') skipped.push(id);
  }
  const skip = (path: string) => skipped.some((id) => path.startsWith(`workspaces/${id}/`) || path === `workspaces/${id}` || path.endsWith(`/memberships/${id}`));
  const moving = shared.filter((d) => !skip(d.path));

  const writer = firestore.bulkWriter();
  const failed: string[] = [];
  for (const { path, data } of moving) {
    // A workspace's own record goes last, so a run that stopped half way is picked up again.
    if (/^workspaces\/[^/]+$/.test(path)) continue;
    writer.set(firestore.doc(path), toRemote(data) as RemoteData).catch(() => failed.push(path));
  }
  await writer.flush();

  const rest = {
    put: async (path: string, data: DocumentData) => { await firestore.doc(path).set(toRemote(data) as RemoteData); },
    get: async (path: string) => (await firestore.doc(path).get()).data() ?? null,
  } as unknown as Rest;
  const store = firestoreFiles(rest, owner.uid);
  let copied = 0;
  for (const file of files) {
    if (!workspaces.some((id) => file.meta.name.startsWith(`workspaces/${id}/`)) || skip(file.meta.name)) continue;
    await store.put(file.meta, await file.read()).then(() => copied++, () => failed.push(file.meta.name));
  }

  if (!failed.length) {
    for (const { path, data } of moving) {
      if (/^workspaces\/[^/]+$/.test(path)) await firestore.doc(path).set(toRemote(data) as RemoteData);
    }
  }
  await writer.close();
  return { documents: moving.length, files: copied, skipped, failed };
}

/** Runs once, at the first sign-in on a PC that has the key. The data stays on this PC too. */
export async function moveLocalData(config: NonNullable<CloudConfig['firebase']>, owner: MigrateInput['owner']) {
  const database = join(dataDir(), 'yg.db');
  const done = join(dataDir(), 'moved-to-team.json');
  if (!config.serviceAccount || existsSync(done) || !existsSync(database)) return;
  backupDatabase(database);
  const folder = join(dataDir(), 'files');
  const files: MigrateInput['files'] = [];
  for (const entry of await readdir(folder).catch(() => [] as string[])) {
    if (!entry.endsWith('.json')) continue;
    const meta = JSON.parse(await readFile(join(folder, entry), 'utf8')) as Metadata;
    files.push({ meta, read: () => readFile(join(folder, createHash('sha256').update(meta.name).digest('hex'))) });
  }
  const result = await migrate({ firestore: getFirestore(adminApp(config)), owner, docs: new Engine(database).all(), files });
  if (result.failed.length) throw new Error(`Not everything was moved; it is tried again at the next start: ${result.failed.slice(0, 5).join(', ')}`);
  writeFileSync(done, JSON.stringify({ uid: owner.uid, at: Date.now(), ...result }));
}
