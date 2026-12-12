/**
 * The local database: documents held in memory and written through to one SQLite file.
 * One process owns the file; every change goes through `commit`, which is atomic.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  clone, decode, encode, mergeData, replaceData, updateData, type DocumentData, type QuerySpec, type Row, runQuery,
} from './values.js';

export interface Rec extends Row { ctime: number; mtime: number; version: number }

export type Write =
  | { type: 'set'; path: string; data: DocumentData; merge?: boolean }
  | { type: 'create'; path: string; data: DocumentData }
  | { type: 'update'; path: string; fields: [string[], unknown][] }
  | { type: 'delete'; path: string };

/** What a transaction read, so `commit` can refuse if it changed in the meantime. */
export type Read = { doc: string; version: number } | { collection: string; group?: boolean; version: number };

export interface Change { path: string; before: Rec | null; after: Rec | null }

export class DbError extends Error {
  /** gRPC codes, as callers check them: 5 not found, 6 already exists, 10 aborted. */
  constructor(public readonly code: 5 | 6 | 10, message: string) { super(message); }
}

export const splitPath = (path: string) => {
  const at = path.lastIndexOf('/');
  return { parent: at < 0 ? '' : path.slice(0, at), id: path.slice(at + 1) };
};
const groupOf = (collection: string) => splitPath(collection).id;

export class Engine {
  private readonly cols = new Map<string, Map<string, Rec>>();
  private readonly colVersions = new Map<string, number>();
  private readonly groupVersions = new Map<string, number>();
  private readonly listeners = new Set<(changes: Change[]) => void>();
  private version = 0;
  private lastAt = 0;
  private readonly sql: DatabaseSync;

  /** `file` may be ':memory:' for tests. */
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.sql.exec('CREATE TABLE IF NOT EXISTS docs (path TEXT PRIMARY KEY, data TEXT NOT NULL, ctime INTEGER NOT NULL, mtime INTEGER NOT NULL)');
    for (const row of this.sql.prepare('SELECT path, data, ctime, mtime FROM docs').all()) {
      const path = row.path as string;
      this.put({ path, id: splitPath(path).id, data: decode(JSON.parse(row.data as string)) as DocumentData, ctime: Number(row.ctime), mtime: Number(row.mtime), version: ++this.version });
    }
  }

  close() { this.sql.close(); }

  onChange(listener: (changes: Change[]) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private put(rec: Rec) {
    const { parent } = splitPath(rec.path);
    let col = this.cols.get(parent);
    if (!col) this.cols.set(parent, (col = new Map()));
    col.set(rec.id, rec);
  }

  get(path: string): Rec | null {
    const { parent, id } = splitPath(path);
    return this.cols.get(parent)?.get(id) ?? null;
  }

  private *rows(q: QuerySpec): Iterable<Rec> {
    if (!q.group) { yield* this.cols.get(q.path)?.values() ?? []; return; }
    for (const [path, col] of this.cols) if (groupOf(path) === q.path) yield* col.values();
  }

  query(q: QuerySpec): Rec[] {
    return runQuery(this.rows(q), q);
  }

  /** Every stored document path under `prefix` (a document or collection path), including itself. */
  under(prefix: string): string[] {
    const out: string[] = [];
    if (this.get(prefix)) out.push(prefix);
    for (const [col, docs] of this.cols) {
      if (col === prefix || col.startsWith(`${prefix}/`)) for (const rec of docs.values()) out.push(rec.path);
    }
    return out;
  }

  /** Document ids in a collection, including documents that exist only as parents of subcollections. */
  documentIds(collection: string): string[] {
    const ids = new Set(this.cols.get(collection)?.keys() ?? []);
    for (const [path, docs] of this.cols) {
      if (docs.size && path.startsWith(`${collection}/`)) ids.add(path.slice(collection.length + 1).split('/')[0]!);
    }
    return [...ids].sort();
  }

  readOf(path: string): Read {
    return { doc: path, version: this.get(path)?.version ?? 0 };
  }

  readOfQuery(q: QuerySpec): Read {
    return { collection: q.path, ...(q.group ? { group: true } : {}), version: (q.group ? this.groupVersions : this.colVersions).get(q.path) ?? 0 };
  }

  private current(read: Read) {
    if ('doc' in read) return this.get(read.doc)?.version ?? 0;
    return (read.group ? this.groupVersions : this.colVersions).get(read.collection) ?? 0;
  }

  commit(writes: Write[], reads: Read[] = []): number {
    for (const read of reads) if (this.current(read) !== read.version) throw new DbError(10, 'The data changed during the transaction');
    // Strictly increasing, so an update time also identifies the change.
    const at = (this.lastAt = Math.max(Date.now(), this.lastAt + 1));
    const staged = new Map<string, Rec | null>();
    for (const w of writes) {
      const before = staged.has(w.path) ? staged.get(w.path)! : this.get(w.path);
      let data: DocumentData | null;
      if (w.type === 'delete') data = null;
      else if (w.type === 'create') {
        if (before) throw new DbError(6, `Document already exists: ${w.path}`);
        data = replaceData(w.data, undefined, at);
      } else if (w.type === 'update') {
        if (!before) throw new DbError(5, `No document to update: ${w.path}`);
        data = updateData(before.data, w.fields, at);
      } else data = w.merge ? mergeData(before ? clone(before.data) : undefined, w.data, at) : replaceData(w.data, before?.data, at);
      staged.set(w.path, data && { path: w.path, id: splitPath(w.path).id, data, ctime: before?.ctime ?? at, mtime: at, version: ++this.version });
    }

    const changes: Change[] = [];
    for (const [path, after] of staged) {
      const before = this.get(path);
      if (before || after) changes.push({ path, before, after });
    }
    if (!changes.length) return at;

    const upsert = this.sql.prepare('INSERT INTO docs (path, data, ctime, mtime) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET data = excluded.data, ctime = excluded.ctime, mtime = excluded.mtime');
    const remove = this.sql.prepare('DELETE FROM docs WHERE path = ?');
    this.sql.exec('BEGIN');
    try {
      for (const { path, after } of changes) {
        if (after) upsert.run(path, JSON.stringify(encode(after.data)), after.ctime, after.mtime);
        else remove.run(path);
      }
      this.sql.exec('COMMIT');
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    }

    for (const { path, after } of changes) {
      const { parent, id } = splitPath(path);
      if (after) this.put(after);
      else this.cols.get(parent)?.delete(id);
      this.colVersions.set(parent, this.version);
      this.groupVersions.set(groupOf(parent), this.version);
    }
    for (const listener of this.listeners) listener(changes);
    return at;
  }
}
