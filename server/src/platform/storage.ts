/**
 * Uploaded files, kept in the data folder. Each object is its bytes plus a JSON file of metadata. With ImageKit
 * configured, each is also copied there and recorded under `_files/`, so another PC can fetch it. In team mode the
 * files are also shared through `RemoteFiles` (Firestore), which is where teammates' PCs get them.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir, getDatabase } from '@brainiac/localdb/admin';
import { cloudConfig } from '../cloud/config.js';
import { ikDelete, ikDownload, ikUpload } from '../cloud/imagekit.js';
import { objectFinalized } from './events.js';

export const BUCKET = 'brainiac-local';

export interface Metadata {
  name: string;
  generation: string;
  size: number;
  contentType?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
}

export class StorageError extends Error {
  constructor(readonly code: 404 | 412, message: string) { super(message); }
}

const folder = () => join(dataDir(), 'files');
const keyOf = (name: string) => createHash('sha256').update(name).digest('hex');
const base = (name: string) => join(folder(), keyOf(name));
let lastGeneration = 0;

export interface RemoteFiles {
  put(meta: Metadata, bytes: Buffer): Promise<void>;
  head(name: string): Promise<Metadata | null>;
  get(name: string): Promise<Buffer | null>;
  remove(name: string): Promise<void>;
}
let team: RemoteFiles | null = null;

/** Set while someone is signed in to a team. */
export function setTeamFiles(files: RemoteFiles | null) { team = files; }

/** Which version of a file the team already has. */
const sentFile = (name: string) => `${base(name)}.sent`;

async function share(name: string) {
  if (!team) return;
  const meta = await readFile(`${base(name)}.json`, 'utf8').then((t) => JSON.parse(t) as Metadata, () => null);
  // An attachment is shared once it has been checked, not as it arrived.
  if (!meta || (name.includes('/attachments/') && !meta.metadata?.brainiacVerifiedType)) return;
  if (await readFile(sentFile(name), 'utf8').catch(() => '') === meta.generation) return;
  await team.put(meta, await readFile(base(name)));
  await writeFile(sentFile(name), meta.generation);
}

/** Shares what could not be shared earlier (offline, or the app closed). */
export async function shareFiles() {
  if (!team) return;
  for (const entry of await readdir(folder()).catch(() => [] as string[])) {
    if (!entry.endsWith('.json')) continue;
    const { name } = JSON.parse(await readFile(join(folder(), entry), 'utf8')) as Metadata;
    await inOrder(name, () => share(name)).catch((e: unknown) => console.error('A file was not shared with the team yet', name, e));
  }
}

/** A PC with ImageKit keys also backs up the team's files it has not opened: fetching one copies it there. */
export async function backupTeamFiles() {
  if (!team || !cloudConfig().imagekit) return;
  const db = getDatabase();
  const names: string[] = [];
  for (const d of (await db.collectionGroup('attachments').where('state', '==', 'ready').limit(2000).get()).docs) {
    names.push(`${d.ref.parent.parent!.path}/attachments/${d.id}/${d.get('fileName') as string}`);
  }
  for (const d of (await db.collectionGroup('messages').where('file', '!=', null).limit(2000).get()).docs) {
    const file = d.get('file') as { id: string; name: string } | undefined;
    if (file) names.push(`${d.ref.parent.parent!.path}/${file.id}/${file.name}`);
  }
  for (const name of names) await bucket.file(name).getMetadata().catch(() => {});
}

interface CloudFile { meta: Metadata; fileId: string; filePath: string; deleted?: boolean }
const record = (name: string) => getDatabase().doc(`_files/${keyOf(name)}`);
const cloudFile = async (name: string) => (await record(name).get()).data() as CloudFile | undefined;

async function read(name: string): Promise<Metadata | null> {
  const local = await readFile(`${base(name)}.json`, 'utf8').then((t) => JSON.parse(t) as Metadata, () => null);
  if (local) return local;
  const shared = await team?.head(name);
  if (shared || !cloudConfig().imagekit) return shared ?? null;
  const remote = await cloudFile(name);
  return remote && !remote.deleted ? remote.meta : null;
}

/** ImageKit work on one file happens in order, so a delete cannot overtake its own upload. */
const queue = new Map<string, Promise<unknown>>();
function inOrder(name: string, work: () => Promise<void>): Promise<void> {
  const next = (queue.get(name) ?? Promise.resolve()).then(work, work);
  queue.set(name, next);
  const done = () => { if (queue.get(name) === next) queue.delete(name); };
  void next.then(done, done);
  return next;
}

/** Copies the local file to ImageKit (a second copy, from a PC that has the keys), replacing an older copy. */
async function mirror(meta: Metadata) {
  const config = cloudConfig().imagekit;
  if (!config) return;
  const old = await cloudFile(meta.name);
  if (old && !old.deleted && old.meta.generation === meta.generation) return;
  const uploaded = await ikUpload(config, `${keyOf(meta.name)}-${meta.generation}`, await readFile(base(meta.name)));
  await record(meta.name).set({ meta: JSON.parse(JSON.stringify(meta)) as Metadata, ...uploaded });
  if (old) await ikDelete(config, old.fileId);
}

async function unmirror(name: string) {
  const config = cloudConfig().imagekit;
  const remote = config && await cloudFile(name);
  if (!config || !remote) return;
  // Marked first, so a failed delete is retried at the next start.
  await record(name).set({ ...remote, deleted: true });
  await ikDelete(config, remote.fileId);
  await record(name).delete();
}

const later = (work: Promise<unknown>) => void work.catch((e: unknown) => console.error('A file copy failed; it will be retried', e));

/** Finishes what an earlier run could not: uploads not yet copied and deletes not yet done. */
export async function syncFiles() {
  if (!cloudConfig().imagekit) return;
  for (const snap of (await getDatabase().collection('_files').get()).docs) {
    const { name } = snap.get('meta') as Metadata;
    if (snap.get('deleted')) await inOrder(name, () => unmirror(name));
  }
  for (const entry of await readdir(folder()).catch(() => [] as string[])) {
    if (!entry.endsWith('.json')) continue;
    const meta = JSON.parse(await readFile(join(folder(), entry), 'utf8')) as Metadata;
    await inOrder(meta.name, () => mirror(meta));
  }
}

export class LocalFile {
  constructor(readonly name: string, private readonly generation?: string) {}

  private async current(): Promise<Metadata> {
    const meta = await read(this.name);
    if (!meta || (this.generation && meta.generation !== this.generation)) throw new StorageError(404, 'No such file');
    await this.fetchIfMissing(meta);
    return meta;
  }

  /** A file uploaded from another PC is downloaded on first use. */
  private async fetchIfMissing(meta: Metadata) {
    if (await readFile(`${base(this.name)}.json`).then(() => true, () => false)) return;
    const config = cloudConfig().imagekit;
    const fromTeam = await team?.get(this.name);
    const bytes = fromTeam ?? (config ? await ikDownload(config, (await cloudFile(this.name))!.filePath) : null);
    if (!bytes) throw new StorageError(404, 'No such file');
    await mkdir(folder(), { recursive: true });
    await writeFile(base(this.name), bytes);
    await writeFile(`${base(this.name)}.json`, JSON.stringify(meta));
    if (fromTeam) {
      await writeFile(sentFile(this.name), meta.generation);
      later(inOrder(this.name, () => mirror(meta)));
    }
  }

  async getMetadata(): Promise<[Metadata]> { return [await this.current()]; }
  /** Where the bytes are on this PC, fetching them first if needed. */
  async localPath(): Promise<string> { await this.current(); return base(this.name); }
  async exists(): Promise<[boolean]> { return [await this.current().then(() => true, () => false)]; }

  async download(_options?: object): Promise<[Buffer]> {
    await this.current();
    return [await readFile(base(this.name))];
  }

  createReadStream(_options?: object) { return createReadStream(base(this.name)); }

  async save(bytes: Buffer, options: { resumable?: boolean; preconditionOpts?: { ifGenerationMatch?: string | number }; metadata?: Partial<Metadata>; checked?: boolean } = {}) {
    const wanted = options.preconditionOpts?.ifGenerationMatch;
    if (wanted !== undefined && ((await read(this.name))?.generation ?? '0') !== String(wanted)) throw new StorageError(412, 'The file changed');
    const generation = String((lastGeneration = Math.max(Date.now() * 1000, lastGeneration + 1)));
    const meta: Metadata = { ...options.metadata, name: this.name, generation, size: bytes.length };
    await mkdir(folder(), { recursive: true });
    const temp = `${base(this.name)}.${randomUUID()}`;
    await writeFile(temp, bytes);
    await rename(temp, base(this.name));
    await writeFile(`${base(this.name)}.json`, JSON.stringify(meta));
    later(inOrder(this.name, () => mirror(meta)));
    later(inOrder(this.name, () => share(this.name)));
    // `checked`: the file and its record were verified before (a transferred project), so it is not inspected again.
    if (!options.checked) objectFinalized({ bucket: BUCKET, name: this.name, generation });
    return generation;
  }

  async delete(options: { ignoreNotFound?: boolean } = {}) {
    try {
      // Not `current()`: deleting must not download the file first.
      if (!await read(this.name)) throw new StorageError(404, 'No such file');
      if (this.generation && (await read(this.name))!.generation !== this.generation) throw new StorageError(404, 'No such file');
    } catch (error) {
      if (options.ignoreNotFound) return;
      throw error;
    }
    await rm(`${base(this.name)}.json`, { force: true });
    await rm(base(this.name), { force: true });
    await rm(sentFile(this.name), { force: true });
    await inOrder(this.name, async () => team?.remove(this.name)).catch((e: unknown) => console.error('The team’s copy was not removed', this.name, e));
    await inOrder(this.name, () => unmirror(this.name)).catch((e: unknown) => console.error('ImageKit delete failed; it will be retried at the next start', e));
  }
}

export const bucket = {
  name: BUCKET,
  file: (name: string, options?: { generation?: string | number }) => new LocalFile(name, options?.generation === undefined ? undefined : String(options.generation)),
  async deleteFiles({ prefix }: { prefix: string; force?: boolean }) {
    for (const entry of await readdir(folder()).catch(() => [] as string[])) {
      if (!entry.endsWith('.json')) continue;
      const meta = JSON.parse(await readFile(join(folder(), entry), 'utf8')) as Metadata;
      if (meta.name.startsWith(prefix)) await new LocalFile(meta.name).delete({ ignoreNotFound: true });
    }
    if (!cloudConfig().imagekit) return;
    for (const snap of (await getDatabase().collection('_files').get()).docs) {
      const { name } = snap.get('meta') as Metadata;
      if (name.startsWith(prefix)) await inOrder(name, () => unmirror(name));
    }
  },
};
