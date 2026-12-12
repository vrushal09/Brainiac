/** Uploaded files, kept in the data folder. Each object is its bytes plus a JSON file of metadata. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir } from '@yg/localdb/admin';
import { objectFinalized } from './events.js';

export const BUCKET = 'yg-local';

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
const base = (name: string) => join(folder(), createHash('sha256').update(name).digest('hex'));
let lastGeneration = 0;

async function read(name: string): Promise<Metadata | null> {
  return readFile(`${base(name)}.json`, 'utf8').then((t) => JSON.parse(t) as Metadata, () => null);
}

export class LocalFile {
  constructor(readonly name: string, private readonly generation?: string) {}

  private async current(): Promise<Metadata> {
    const meta = await read(this.name);
    if (!meta || (this.generation && meta.generation !== this.generation)) throw new StorageError(404, 'No such file');
    return meta;
  }

  async getMetadata(): Promise<[Metadata]> { return [await this.current()]; }
  async exists(): Promise<[boolean]> { return [await this.current().then(() => true, () => false)]; }

  async download(_options?: object): Promise<[Buffer]> {
    await this.current();
    return [await readFile(base(this.name))];
  }

  createReadStream(_options?: object) { return createReadStream(base(this.name)); }

  async save(bytes: Buffer, options: { resumable?: boolean; preconditionOpts?: { ifGenerationMatch?: string | number }; metadata?: Partial<Metadata> } = {}) {
    const wanted = options.preconditionOpts?.ifGenerationMatch;
    if (wanted !== undefined && ((await read(this.name))?.generation ?? '0') !== String(wanted)) throw new StorageError(412, 'The file changed');
    const generation = String((lastGeneration = Math.max(Date.now() * 1000, lastGeneration + 1)));
    const meta: Metadata = { ...options.metadata, name: this.name, generation, size: bytes.length };
    await mkdir(folder(), { recursive: true });
    const temp = `${base(this.name)}.${randomUUID()}`;
    await writeFile(temp, bytes);
    await rename(temp, base(this.name));
    await writeFile(`${base(this.name)}.json`, JSON.stringify(meta));
    objectFinalized({ bucket: BUCKET, name: this.name, generation });
  }

  async delete(options: { ignoreNotFound?: boolean } = {}) {
    try {
      await this.current();
    } catch (error) {
      if (options.ignoreNotFound) return;
      throw error;
    }
    await rm(`${base(this.name)}.json`, { force: true });
    await rm(base(this.name), { force: true });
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
  },
};
