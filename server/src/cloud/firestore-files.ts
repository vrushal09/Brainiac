/**
 * Team files in Firestore: a header document plus the bytes in pieces, beside the issue or chat they belong to, so
 * the rules of that issue or chat protect them. A document holds at most 1 MiB.
 */
import { createHash } from 'node:crypto';
import type { Metadata, RemoteFiles } from '../platform/storage.js';
import { RemoteError, type Rest } from './rest.js';

const PIECE = 700 * 1024;

/** `workspaces/{ws}/issues|chats/{id}/…` → where that file lives in Firestore. */
export function filePath(name: string): string | null {
  const container = /^workspaces\/[^/]+\/(issues|chats)\/[^/]+(?=\/)/.exec(name)?.[0];
  return container ? `${container}/files/${createHash('sha256').update(name).digest('hex')}` : null;
}

export function firestoreFiles(rest: Rest, uid: string): RemoteFiles {
  /** The header, or null when there is no such file or this person may not see it. */
  const header = async (path: string) => rest.get(path).catch((e: unknown) => {
    if (e instanceof RemoteError && e.status === 403) return null;
    throw e;
  });
  return {
    async put(meta: Metadata, bytes: Buffer) {
      const path = filePath(meta.name);
      if (!path) return;
      const pieces = Math.ceil(bytes.length / PIECE);
      for (let i = 0; i < pieces; i++) await rest.put(`${path}/parts/${i}`, { by: uid, data: bytes.subarray(i * PIECE, (i + 1) * PIECE) });
      // Written last: a header means every piece is there.
      await rest.put(path, { by: uid, pieces, meta: JSON.parse(JSON.stringify(meta)) as Metadata });
    },
    async head(name: string) {
      const path = filePath(name);
      return path ? ((await header(path))?.meta as Metadata | undefined) ?? null : null;
    },
    async get(name: string) {
      const path = filePath(name);
      const found = path && await header(path);
      if (!path || !found) return null;
      const pieces = await Promise.all(Array.from({ length: found.pieces as number }, (_, i) => rest.get(`${path}/parts/${i}`)));
      return Buffer.concat(pieces.map((p) => p!.data as Buffer));
    },
    async remove(name: string) {
      const path = filePath(name);
      const found = path && await header(path);
      if (!path || !found) return;
      await rest.remove(path);
      for (let i = 0; i < (found.pieces as number); i++) await rest.remove(`${path}/parts/${i}`);
    },
  };
}
