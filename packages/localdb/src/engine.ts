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

/** Records that belong to this PC only and are never copied to the cloud. */
export const isDeviceOnly = (path: string) => path.startsWith('_server/localAuth/') || path.startsWith('_server/schedules/');

/** One change as recorded for upload. `fields` are the top-level keys an update touched. */
export interface Op { path: string; kind: 'create' | 'set' | 'delete'; data?: DocumentData; fields?: string[]; add?: Record<string, number> }

/**
 * Collections that only work on the PC that made them (their tokens, secrets, devices, file bytes or running agents are there; what to run and when, in `automations`, `agentRepos`, `agentBriefs` and `workflows`, is shared), and
 * `_` records, the app's own bookkeeping. A team does not share them.
 */
const LOCAL = new Set(['apiTokens', 'webhooks', 'devices', 'deviceSecrets', 'agentRuns', 'agentPrefs', 'agentPicks']);
const sharedPath = (path: string) => !path.split('/').some((s, i) => s.startsWith('_') || (i % 2 === 0 && LOCAL.has(s)));
/** A run itself (status, pull request, links) plus its chat messages and timeline events are shared so mobile & teammates can follow and reply; the rendered prompt stays on its PC. */
const isRunShared = (path: string) => /^workspaces\/[^/]+\/agentRuns\/[^/]+(?:\/(?:messages|events)\/[^/]+)?$/.test(path);
export const isShared = (path: string) => isRunShared(path) || sharedPath(path);
/** Counters several people change: uploaded as an amount to add, so no one's count is overwritten. */
const COUNTERS = new Set(['issueCount', 'completedIssueCount']);

export const splitPath = (path: string) => {
  const at = path.lastIndexOf('/');
  return { parent: at < 0 ? '' : path.slice(0, at), id: path.slice(at + 1) };
};
const groupOf = (collection: string) => splitPath(collection).id;

function opOf({ path, before, after }: Change): Op {
  if (!after) return { path, kind: 'delete' };
  if (!before) return { path, kind: 'create', data: after.data };
  const keys = new Set([...Object.keys(before.data), ...Object.keys(after.data)]);
  const same = (k: string) => JSON.stringify(encode(before.data[k])) === JSON.stringify(encode(after.data[k]));
  const changed = [...keys].filter((k) => !same(k));
  const counted = changed.filter((k) => COUNTERS.has(k) && typeof before.data[k] === 'number' && typeof after.data[k] === 'number');
  return {
    path, kind: 'set', data: after.data, fields: changed.filter((k) => !counted.includes(k)),
    ...(counted.length ? { add: Object.fromEntries(counted.map((k) => [k, (after.data[k] as number) - (before.data[k] as number)])) } : {}),
  };
}

export class Engine {
  private readonly cols = new Map<string, Map<string, Rec>>();
  private readonly colVersions = new Map<string, number>();
  private readonly groupVersions = new Map<string, number>();
  private readonly listeners = new Set<(changes: Change[]) => void>();
  private readonly viewers = new Set<(changes: Change[]) => void>();
  private version = 0;
  private lastAt = 0;
  private readonly sql: DatabaseSync;

  /** `file` may be ':memory:' for tests. */
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.sql.exec('CREATE TABLE IF NOT EXISTS docs (path TEXT PRIMARY KEY, data TEXT NOT NULL, ctime INTEGER NOT NULL, mtime INTEGER NOT NULL)');
    // What still has to be copied to the cloud, and small facts about that copy.
    this.sql.exec('CREATE TABLE IF NOT EXISTS outbox (path TEXT PRIMARY KEY, seq INTEGER NOT NULL)');
    // Team mode: local commits waiting for Firestore, and those it refused.
    this.sql.exec('CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY AUTOINCREMENT, ops TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS rejected (seq INTEGER PRIMARY KEY AUTOINCREMENT, ops TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    // Records of someone who signed out that the cloud may not have yet (see `reset`).
    this.sql.exec('CREATE TABLE IF NOT EXISTS stash (path TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL, ctime INTEGER NOT NULL, mtime INTEGER NOT NULL)');
    this.seq = Number(this.sql.prepare('SELECT MAX(seq) AS n FROM outbox').get()?.n ?? 0);
    for (const row of this.sql.prepare('SELECT path, data, ctime, mtime FROM docs').all()) {
      const path = row.path as string;
      this.put({ path, id: splitPath(path).id, data: decode(JSON.parse(row.data as string)) as DocumentData, ctime: Number(row.ctime), mtime: Number(row.mtime), version: ++this.version });
    }
  }

  close() { this.sql.close(); }

  private seq = 0;
  /** Set in team mode: each commit is recorded whole, so it can be uploaded as one. */
  logCommits = false;

  nextCommit(): { seq: number; ops: Op[] } | null {
    const row = this.sql.prepare('SELECT seq, ops FROM log ORDER BY seq LIMIT 1').get();
    return row ? { seq: Number(row.seq), ops: decode(JSON.parse(row.ops as string)) as Op[] } : null;
  }

  /** Paths with changes not uploaded yet; the cloud's copy must not overwrite them. */
  unsent(): Set<string> {
    return new Set(this.sql.prepare('SELECT ops FROM log').all().flatMap((r) => (JSON.parse(r.ops as string) as Op[]).map((o) => o.path)));
  }

  commitDone(seq: number) { this.sql.prepare('DELETE FROM log WHERE seq = ?').run(seq); }

  /** Keeps a refused commit, so nothing typed is ever thrown away. */
  commitRejected(seq: number, ops: Op[], reason: string) {
    this.sql.prepare('INSERT INTO rejected (ops, reason, at) VALUES (?, ?, ?)').run(JSON.stringify(encode(ops)), reason, Date.now());
    this.commitDone(seq);
  }

  rejectedCommits(): { ops: Op[]; reason: string }[] {
    return this.sql.prepare('SELECT ops, reason FROM rejected ORDER BY seq').all().map((r) => ({ ops: decode(JSON.parse(r.ops as string)) as Op[], reason: r.reason as string }));
  }

  /** Takes documents from the cloud (`data: null` removes one). Not logged, and triggers are not told. */
  applyRemote(docs: { path: string; data: DocumentData | null }[]) {
    const changes: Change[] = [];
    for (const { path, data } of docs) {
      const before = this.get(path);
      if (!data && !before) continue;
      if (data && before && JSON.stringify(encode(before.data)) === JSON.stringify(encode(data))) continue;
      const at = (this.lastAt = Math.max(Date.now(), this.lastAt + 1));
      changes.push({ path, before, after: data && { path, id: splitPath(path).id, data, ctime: before?.ctime ?? at, mtime: at, version: ++this.version } });
    }
    this.persist(changes, false);
    for (const listener of this.viewers) listener(changes);
  }

  /** Set when the database is mirrored to the cloud: every change is then noted in the outbox. */
  track = false;

  private note(path: string) {
    if (!isDeviceOnly(path)) this.sql.prepare('INSERT INTO outbox (path, seq) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET seq = excluded.seq').run(path, ++this.seq);
  }

  /** The oldest changes still to be copied. */
  pending(limit: number, afterSeq = 0): { path: string; seq: number }[] {
    return this.sql.prepare('SELECT path, seq FROM outbox WHERE seq > ? ORDER BY seq LIMIT ?').all(afterSeq, limit)
      .map((r) => ({ path: r.path as string, seq: Number(r.seq) }));
  }

  /** Forgets a change that was copied, unless the record changed again meanwhile. */
  ack(items: { path: string; seq: number }[]) {
    const stmt = this.sql.prepare('DELETE FROM outbox WHERE path = ? AND seq = ?');
    for (const { path, seq } of items) stmt.run(path, seq);
  }

  /** Puts every record in the outbox (first upload of an existing database). */
  markAll() {
    for (const col of this.cols.values()) for (const rec of col.values()) this.note(rec.path);
  }

  meta(key: string): string | undefined {
    return this.sql.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value as string | undefined;
  }

  setMeta(key: string, value: string) {
    this.sql.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /**
   * Empties the shared copy, for another person signing in (the cloud has it, so it comes back). What belongs to this
   * PC (devices, secrets, the chat of agent runs) is not in the cloud and is never emptied: that would
   * be the only copy. Unsent changes are set aside, not lost.
   */
  reset() {
    const outgoing = this.meta('user') ?? '';
    this.stashUnpublished(outgoing);
    this.sql.prepare('INSERT INTO rejected (ops, reason, at) SELECT ops, ?, ? FROM log ORDER BY seq').run('Signed out before upload', Date.now());
    this.sql.exec('DELETE FROM log; DELETE FROM meta;');
    this.applyRemote([...this.cols.values()].flatMap((col) => [...col.values()]).filter((r) => isShared(r.path)).map((r) => ({ path: r.path, data: null })));
  }

  /**
   * What to run and when (automations, code setups, briefs, workflows) was on this PC alone before it became shared, so
   * the cloud may not have it yet. It is set aside under the person who made it, and comes back when they sign in again.
   */
  private stashUnpublished(outgoing: string) {
    const kinds = new Set(['automations', 'agentRepos', 'agentBriefs', 'workflows', 'agentRuns']);
    const put = this.sql.prepare('INSERT OR REPLACE INTO stash (path, owner, data, ctime, mtime) VALUES (?, ?, ?, ?, ?)');
    for (const col of this.cols.values()) {
      for (const rec of col.values()) {
        const parts = rec.path.split('/');
        if (parts[0] !== 'workspaces' || !kinds.has(parts[2] ?? '')) continue;
        if (parts[2] === 'agentRuns' && parts.length > 4 && parts[4] !== 'messages' && parts[4] !== 'events') continue; // a run's prompt stays on this PC and is never emptied
        const parent = parts.length > 4 ? this.get(parts.slice(0, 4).join('/')) : rec;
        put.run(rec.path, String(parent?.data.createdBy ?? parent?.data.requestedBy ?? outgoing), JSON.stringify(encode(rec.data)), rec.ctime, rec.mtime);
      }
    }
  }

  /** Puts back what this person set aside when they signed out (never over a record that is there). Returns how many. */
  unstash(owner: string): number {
    const rows = this.sql.prepare('SELECT path, data, ctime, mtime FROM stash WHERE owner = ?').all(owner);
    const changes: Change[] = [];
    for (const row of rows) {
      const path = row.path as string;
      if (this.get(path)) continue;
      const data = decode(JSON.parse(row.data as string)) as DocumentData;
      changes.push({ path, before: null, after: { path, id: splitPath(path).id, data, ctime: Number(row.ctime), mtime: Number(row.mtime), version: ++this.version } });
    }
    if (changes.length) { this.persist(changes, false); for (const listener of this.viewers) listener(changes); }
    this.sql.prepare('DELETE FROM stash WHERE owner = ?').run(owner);
    return changes.length;
  }

  /** Replaces the local copy with the cloud's, keeping this PC's own records. Listeners are not told. */
  replaceAll(records: { path: string; data: DocumentData; ctime: number; mtime: number }[]) {
    const stale = [...this.cols.values()].flatMap((col) => [...col.values()]).filter((r) => isShared(r.path));
    const insert = this.sql.prepare('INSERT OR REPLACE INTO docs (path, data, ctime, mtime) VALUES (?, ?, ?, ?)');
    const remove = this.sql.prepare('DELETE FROM docs WHERE path = ?');
    this.sql.exec('BEGIN');
    try {
      for (const r of stale) remove.run(r.path);
      for (const r of records) insert.run(r.path, JSON.stringify(encode(r.data)), r.ctime, r.mtime);
      this.sql.exec('COMMIT');
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    }
    for (const r of stale) this.cols.get(splitPath(r.path).parent)?.delete(r.id);
    for (const r of records) this.put({ ...r, id: splitPath(r.path).id, version: ++this.version });
  }

  /** `remote`: also told about changes that arrived from the cloud (views want them, triggers do not). */
  onChange(listener: (changes: Change[]) => void, { remote = false } = {}) {
    this.listeners.add(listener);
    if (remote) this.viewers.add(listener);
    return () => { this.listeners.delete(listener); this.viewers.delete(listener); };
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
  /** Every record, for moving the data elsewhere. */
  all(): { path: string; data: DocumentData }[] {
    return [...this.cols.values()].flatMap((docs) => [...docs.values()].map(({ path, data }) => ({ path, data })));
  }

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
    this.persist(changes, true);
    for (const listener of this.listeners) listener(changes);
    return at;
  }

  private persist(changes: Change[], local: boolean) {
    const upsert = this.sql.prepare('INSERT INTO docs (path, data, ctime, mtime) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET data = excluded.data, ctime = excluded.ctime, mtime = excluded.mtime');
    const remove = this.sql.prepare('DELETE FROM docs WHERE path = ?');
    this.sql.exec('BEGIN');
    try {
      for (const { path, after } of changes) {
        if (after) upsert.run(path, JSON.stringify(encode(after.data)), after.ctime, after.mtime);
        else remove.run(path);
        if (local && this.track) this.note(path);
      }
      if (local && this.logCommits) {
        const ops = changes.filter((c) => isShared(c.path)).map(opOf);
        if (ops.length) this.sql.prepare('INSERT INTO log (ops) VALUES (?)').run(JSON.stringify(encode(ops)));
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
  }
}
