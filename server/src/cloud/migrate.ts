/**
 * Moves the data already on this PC into Firestore under the signed-in person's account, with their own sign-in: each
 * workspace starts marked `importing`, which the rules let its owner fill as it was. The local database is only read,
 * and a workspace already finished or belonging to someone else is left alone.
 */
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { databaseFile, dataDir } from '@brainiac/localdb/admin';
import { backupDatabase } from '@brainiac/localdb/backup';
import { Engine, isShared } from '@brainiac/localdb/engine';
import type { DocumentData } from '@brainiac/localdb/values';
import type { Metadata } from '../platform/storage.js';
import { firestoreFiles } from './firestore-files.js';
import { RemoteError, type Rest } from './rest.js';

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
  rest: Rest;
  owner: { uid: string; email: string; displayName: string };
  docs: { path: string; data: DocumentData }[];
  files: { meta: Metadata; read(): Promise<Buffer> }[];
}

/** A few at a time, one write each: the rules look documents up, and Firestore limits that per write. */
async function each<T>(items: T[], work: (item: T) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += 10) await Promise.all(items.slice(i, i + 10).map(work));
}

const refused = (e: unknown) => {
  if (e instanceof RemoteError && e.refused) return null;
  throw e;
};

export async function migrate({ rest, owner, docs, files }: MigrateInput) {
  const shared = docs.filter((d) => isShared(d.path)).map((d) => ({
    path: rename(d.path, owner.uid) as string, data: rename(d.data, owner.uid) as DocumentData,
  }));
  const moved = { documents: 0, files: 0, skipped: [] as string[] };
  const store = firestoreFiles(rest, owner.uid);

  for (const workspace of shared.filter((d) => /^workspaces\/[^/]+$/.test(d.path))) {
    const id = workspace.path.split('/')[1]!;
    const record = { ...workspace.data, id, ownerId: owner.uid };
    const marked = { ...record, pausedAt: null, importing: true };
    const created = await rest.commit([{ path: workspace.path, kind: 'create', data: marked }]).then(() => true, refused);
    if (!created) {
      const there = await rest.get(workspace.path).catch(refused);
      // Finished earlier, or not this person's: left as it is. Still marked: an earlier run stopped half way.
      if (there?.importing !== true) { moved.skipped.push(id); continue; }
    }
    const inside = shared.filter((d) => d.path.startsWith(`${workspace.path}/`)).map((d) => (d.path === `${workspace.path}/members/${owner.uid}`
      ? { ...d, data: { ...d.data, email: owner.email, displayName: d.data.displayName || owner.displayName } } : d));
    // The membership first: the person's own list of workspaces is checked against it.
    await each(inside, (d) => rest.put(d.path, d.data));
    const mine = shared.filter((d) => d.path.startsWith(`users/${owner.uid}/`) && (d.data.workspaceId === id || d.path === `users/${owner.uid}/preferences/${id}`));
    await each(mine, (d) => rest.put(d.path, d.data));
    const own = files.filter((f) => f.meta.name.startsWith(`${workspace.path}/`));
    for (const file of own) await store.put(file.meta, await file.read());
    // Removing the mark ends the free writing.
    await rest.put(workspace.path, record);
    moved.documents += inside.length + mine.length + 1;
    moved.files += own.length;
  }
  return moved;
}

/** Runs once, at the first sign-in on a PC that had data. The data stays on this PC too. */
export async function moveLocalData(rest: Rest, owner: MigrateInput['owner']) {
  const database = databaseFile();
  const done = join(dataDir(), 'moved-to-team.json');
  // A run that found nothing does not count: the data may be put back later.
  const before = existsSync(done) ? (JSON.parse(await readFile(done, 'utf8')) as { documents?: number }) : null;
  if (before?.documents || !existsSync(database)) return;
  backupDatabase(database);
  const folder = join(dataDir(), 'files');
  const files: MigrateInput['files'] = [];
  for (const entry of await readdir(folder).catch(() => [] as string[])) {
    if (!entry.endsWith('.json')) continue;
    const meta = JSON.parse(await readFile(join(folder, entry), 'utf8')) as Metadata;
    files.push({ meta, read: () => readFile(join(folder, createHash('sha256').update(meta.name).digest('hex'))) });
  }
  const result = await migrate({ rest, owner, docs: new Engine(database).all(), files });
  writeFileSync(done, JSON.stringify({ uid: owner.uid, at: Date.now(), ...result }));
}
