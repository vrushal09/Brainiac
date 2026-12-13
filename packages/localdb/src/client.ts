/**
 * Browser access to the local database through the Brainiac server: reads and writes over HTTP, live queries
 * refreshed by the server's change stream.
 */
import {
  autoId, clone, decode, emptyQuery, encode, FieldPath, fieldName, readField, updateFields,
  type Direction, type DocumentData, type Operator, type QuerySpec,
} from './values.js';

export { FieldPath, FieldValue, Timestamp, type DocumentData } from './values.js';

export interface Database {
  /** POSTs to a `/db/...` endpoint of the server and returns the parsed body. */
  request(path: string, body: unknown): Promise<unknown>;
  /** Calls `listener` with the collection paths that changed (`null`: anything may have). */
  subscribe(listener: (collections: string[] | null) => void): () => void;
}

interface Stored { path: string; data: unknown; version: number }

export class DocumentSnapshot {
  constructor(readonly ref: DocumentReference, private readonly stored: DocumentData | null) {}
  get id() { return this.ref.id; }
  exists() { return !!this.stored; }
  data(): DocumentData { return clone(this.stored) as DocumentData; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(field: string | FieldPath): any { return this.stored ? clone(readField(this.stored, field)) : undefined; }
}

export class QuerySnapshot {
  constructor(readonly docs: DocumentSnapshot[]) {}
  get size() { return this.docs.length; }
  get empty() { return !this.docs.length; }
  forEach(fn: (d: DocumentSnapshot) => void) { this.docs.forEach(fn); }
}

export class Query {
  constructor(readonly db: Database, readonly spec: QuerySpec) {}
}

export class CollectionReference extends Query {
  constructor(db: Database, readonly path: string) { super(db, emptyQuery(path)); }
}

export class DocumentReference {
  constructor(readonly db: Database, readonly path: string) {}
  get id() { return this.path.slice(this.path.lastIndexOf('/') + 1); }
}

export type QueryConstraint = (spec: QuerySpec) => QuerySpec;

export const where = (field: string | FieldPath, op: Operator, value: unknown): QueryConstraint =>
  (s) => ({ ...s, filters: [...s.filters, [fieldName(field), op, value]] });
export const orderBy = (field: string | FieldPath, direction: Direction = 'asc'): QueryConstraint =>
  (s) => ({ ...s, order: [...s.order, [fieldName(field), direction]] });
export const limit = (n: number): QueryConstraint => (s) => ({ ...s, limit: n });
export const documentId = () => FieldPath.documentId();

export const query = (source: Query, ...constraints: QueryConstraint[]) =>
  new Query(source.db, constraints.reduce((spec, apply) => apply(spec), source.spec));

export const collection = (source: Database | DocumentReference, path: string) =>
  (source instanceof DocumentReference ? new CollectionReference(source.db, `${source.path}/${path}`) : new CollectionReference(source, path));

export function doc(source: Database | CollectionReference, path?: string) {
  if (source instanceof CollectionReference) return new DocumentReference(source.db, `${source.path}/${path ?? autoId()}`);
  return new DocumentReference(source, path!);
}

async function fetchDoc(ref: DocumentReference): Promise<Stored | null> {
  return (await ref.db.request('/db/get', { path: ref.path })) as Stored | null;
}
async function fetchQuery(q: Query): Promise<Stored[]> {
  return (await q.db.request('/db/query', encode(q.spec))) as Stored[];
}
const snapshotOf = (ref: DocumentReference, stored: Stored | null) => new DocumentSnapshot(ref, stored && (decode(stored.data) as DocumentData));
const querySnapshotOf = (db: Database, rows: Stored[]) => new QuerySnapshot(rows.map((r) => snapshotOf(new DocumentReference(db, r.path), r)));

export const getDoc = async (ref: DocumentReference) => snapshotOf(ref, await fetchDoc(ref));
export const getDocs = async (q: Query) => querySnapshotOf(q.db, await fetchQuery(q));

export function onSnapshot(ref: DocumentReference, next: (s: DocumentSnapshot) => void, error?: (e: Error) => void): () => void;
export function onSnapshot(q: Query, next: (s: QuerySnapshot) => void, error?: (e: Error) => void): () => void;
export function onSnapshot(
  target: DocumentReference | Query,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  next: (s: any) => void,
  error: (e: Error) => void = (e) => console.error(e),
): () => void {
  const isDoc = target instanceof DocumentReference;
  const watched = isDoc ? target.path.slice(0, target.path.lastIndexOf('/')) : target.spec.path;
  let closed = false;
  let running = false;
  let stale = false;
  let last: string | null = null;

  const refresh = async () => {
    if (running) { stale = true; return; }
    running = true;
    try {
      do {
        stale = false;
        const result = isDoc ? await fetchDoc(target) : await fetchQuery(target);
        const text = JSON.stringify(result);
        if (!closed && text !== last) {
          last = text;
          next(isDoc ? snapshotOf(target, result as Stored | null) : querySnapshotOf(target.db, result as Stored[]));
        }
      } while (stale && !closed);
    } catch (e) {
      if (!closed) error(e as Error);
    } finally {
      running = false;
    }
  };

  const unsubscribe = target.db.subscribe((changed) => {
    if (!changed || changed.includes(watched)) void refresh();
  });
  void refresh();
  return () => { closed = true; unsubscribe(); };
}

type Write =
  | { type: 'set'; path: string; data: unknown; merge?: boolean }
  | { type: 'update'; path: string; fields: unknown }
  | { type: 'delete'; path: string };

export class WriteBatch {
  protected readonly writes: Write[] = [];
  constructor(protected readonly db: Database) {}
  set(ref: DocumentReference, data: DocumentData, options?: { merge?: boolean }) {
    this.writes.push({ type: 'set', path: ref.path, data: encode(data), merge: options?.merge });
    return this;
  }
  update(ref: DocumentReference, ...args: unknown[]) {
    this.writes.push({ type: 'update', path: ref.path, fields: updateFields(args).map(([k, v]) => [k, v === undefined ? undefined : encode(v)]) });
    return this;
  }
  delete(ref: DocumentReference) {
    this.writes.push({ type: 'delete', path: ref.path });
    return this;
  }
  async commit(): Promise<void> {
    await this.db.request('/db/commit', { writes: this.writes });
  }
}

export const writeBatch = (db: Database) => new WriteBatch(db);

export class Transaction extends WriteBatch {
  private readonly reads: { doc: string; version: number }[] = [];
  async get(ref: DocumentReference) {
    const stored = await fetchDoc(ref);
    this.reads.push({ doc: ref.path, version: stored?.version ?? 0 });
    return snapshotOf(ref, stored);
  }
  override async commit() {
    await this.db.request('/db/commit', { writes: this.writes, reads: this.reads });
  }
}

export async function runTransaction<T>(db: Database, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const tx = new Transaction(db);
    const result = await fn(tx);
    try {
      await tx.commit();
      return result;
    } catch (e) {
      if ((e as { code?: string }).code !== 'aborted' || attempt >= 10) throw e;
    }
  }
}

export const setDoc = (ref: DocumentReference, data: DocumentData, options?: { merge?: boolean }) => writeBatch(ref.db).set(ref, data, options).commit();
export const updateDoc = (ref: DocumentReference, ...args: unknown[]) => writeBatch(ref.db).update(ref, ...args).commit();
export const deleteDoc = (ref: DocumentReference) => writeBatch(ref.db).delete(ref).commit();
