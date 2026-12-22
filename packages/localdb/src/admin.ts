/** Server-side access to the local database: references, queries, batches and transactions. */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { backupDatabase } from './backup.js';
import { DbError, Engine, splitPath, type Read, type Rec, type Write } from './engine.js';
import {
  autoId, clone, emptyQuery, type FieldPath, fieldName, orderOf, readField, Timestamp, updateFields,
  type Direction, type DocumentData, type Operator, type QuerySpec,
} from './values.js';

export { FieldPath, FieldValue, Timestamp, type DocumentData } from './values.js';
export { DbError, Engine, type Change } from './engine.js';

/** Where the database and files live on this PC. */
export const dataDir = () => process.env.YG_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'YG');

type Data = DocumentData;

export class DocumentSnapshot {
  constructor(readonly ref: DocumentReference, private readonly rec: Rec | null, private readonly fields?: string[]) {}
  get id() { return this.ref.id; }
  get exists(): boolean { return !!this.rec; }
  get createTime() { return this.rec ? Timestamp.fromMillis(this.rec.ctime) : undefined; }
  get updateTime() { return this.rec ? Timestamp.fromMillis(this.rec.mtime) : undefined; }
  data(): Data | undefined {
    if (!this.rec) return undefined;
    if (!this.fields) return clone(this.rec.data);
    return clone(Object.fromEntries(this.fields.filter((f) => readField(this.rec!.data, f) !== undefined).map((f) => [f, readField(this.rec!.data, f)])));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(field: string | FieldPath): any { return this.rec ? clone(readField(this.rec.data, field)) : undefined; }
}

export class QueryDocumentSnapshot extends DocumentSnapshot {
  override data(): Data { return super.data()!; }
  override get createTime() { return super.createTime!; }
  override get updateTime() { return super.updateTime!; }
}

export class QuerySnapshot {
  constructor(readonly docs: QueryDocumentSnapshot[]) {}
  get size() { return this.docs.length; }
  get empty() { return !this.docs.length; }
  forEach(fn: (d: QueryDocumentSnapshot) => void) { this.docs.forEach(fn); }
}

export class Query {
  constructor(readonly database: LocalDatabase, readonly spec: QuerySpec) {}

  private with(patch: Partial<QuerySpec>) { return new Query(this.database, { ...this.spec, ...patch }); }

  where(field: string | FieldPath, op: Operator, value: unknown) {
    return this.with({ filters: [...this.spec.filters, [fieldName(field), op, value]] });
  }
  orderBy(field: string | FieldPath, direction: Direction = 'asc') {
    return this.with({ order: [...this.spec.order, [fieldName(field), direction]] });
  }
  limit(n: number) { return this.with({ limit: n }); }
  select(...fields: (string | FieldPath)[]) { return this.with({ select: fields.map(fieldName) }); }

  private cursor(args: unknown[], inclusive: boolean) {
    const [first] = args;
    const values = first instanceof DocumentSnapshot
      ? orderOf(this.spec).map(([f]) => (f === '__name__' ? (this.spec.group ? first.ref.path : first.id) : first.get(f)))
      : args.map((v) => (v instanceof DocumentReference ? (this.spec.group ? v.path : v.id) : v));
    return this.with({ start: { values, inclusive } });
  }
  startAfter(...args: unknown[]) { return this.cursor(args, false); }
  startAt(...args: unknown[]) { return this.cursor(args, true); }

  /** @internal */
  run(): QuerySnapshot {
    return new QuerySnapshot(this.database.engine.query(this.spec)
      .map((rec) => new QueryDocumentSnapshot(this.database.doc(rec.path), rec, this.spec.select)));
  }
  async get() { return this.run(); }
  count() {
    return { get: async () => { const count = this.run().size; return { data: () => ({ count }) }; } };
  }
}

export class CollectionReference extends Query {
  constructor(database: LocalDatabase, readonly path: string) { super(database, emptyQuery(path)); }
  get id() { return splitPath(this.path).id; }
  get parent(): DocumentReference | null {
    const { parent } = splitPath(this.path);
    return parent ? this.database.doc(parent) : null;
  }
  doc(id?: string) { return this.database.doc(`${this.path}/${id ?? autoId()}`); }
  async add(data: Data) {
    const ref = this.doc();
    await ref.create(data);
    return ref;
  }
  async listDocuments() { return this.database.engine.documentIds(this.path).map((id) => this.doc(id)); }
}

export class DocumentReference {
  constructor(readonly database: LocalDatabase, readonly path: string) {}
  get id() { return splitPath(this.path).id; }
  get parent() { return new CollectionReference(this.database, splitPath(this.path).parent); }
  collection(name: string) { return new CollectionReference(this.database, `${this.path}/${name}`); }
  /** @internal */
  snapshot() { return new DocumentSnapshot(this, this.database.engine.get(this.path)); }
  async get() { return this.snapshot(); }
  private async write(w: Write) { this.database.engine.commit([w]); }
  set(data: Data, options?: { merge?: boolean }) { return this.write({ type: 'set', path: this.path, data, merge: options?.merge }); }
  create(data: Data) { return this.write({ type: 'create', path: this.path, data }); }
  update(...args: unknown[]) { return this.write({ type: 'update', path: this.path, fields: updateFields(args) }); }
  delete() { return this.write({ type: 'delete', path: this.path }); }
}

export class WriteBatch {
  protected readonly writes: Write[] = [];
  constructor(protected readonly database: LocalDatabase) {}
  set(ref: DocumentReference, data: Data, options?: { merge?: boolean }) { this.writes.push({ type: 'set', path: ref.path, data, merge: options?.merge }); return this; }
  create(ref: DocumentReference, data: Data) { this.writes.push({ type: 'create', path: ref.path, data }); return this; }
  update(ref: DocumentReference, ...args: unknown[]) { this.writes.push({ type: 'update', path: ref.path, fields: updateFields(args) }); return this; }
  delete(ref: DocumentReference) { this.writes.push({ type: 'delete', path: ref.path }); return this; }
  async commit() { this.database.engine.commit(this.writes); }
}

export class Transaction extends WriteBatch {
  private readonly reads: Read[] = [];

  get(ref: DocumentReference): Promise<DocumentSnapshot>;
  get(query: Query): Promise<QuerySnapshot>;
  async get(target: DocumentReference | Query): Promise<DocumentSnapshot | QuerySnapshot> {
    if (target instanceof DocumentReference) {
      this.reads.push(this.database.engine.readOf(target.path));
      return target.snapshot();
    }
    this.reads.push(this.database.engine.readOfQuery(target.spec));
    return target.run();
  }

  getAll(...refs: DocumentReference[]) { return Promise.all(refs.map((r) => this.get(r))); }

  /** @internal */
  apply() { this.database.engine.commit(this.writes, this.reads); }
}

const MAX_ATTEMPTS = 50;

export class LocalDatabase {
  constructor(readonly engine: Engine) {}
  collection(path: string) { return new CollectionReference(this, path); }
  collectionGroup(id: string) { return new Query(this, emptyQuery(id, true)); }
  doc(path: string) { return new DocumentReference(this, path); }
  batch() { return new WriteBatch(this); }
  async getAll(...refs: DocumentReference[]) { return refs.map((r) => r.snapshot()); }

  /** Optimistic: the callback is re-run if anything it read changed before the commit. */
  async runTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const tx = new Transaction(this);
      const result = await fn(tx);
      try {
        tx.apply();
        return result;
      } catch (e) {
        if (!(e instanceof DbError && e.code === 10) || attempt >= MAX_ATTEMPTS) throw e;
        await new Promise((done) => setTimeout(done, Math.random() * Math.min(attempt * 3, 50)));
      }
    }
  }

  async recursiveDelete(ref: DocumentReference | CollectionReference) {
    this.engine.commit(this.engine.under(ref.path).map((path) => ({ type: 'delete' as const, path })));
  }
}

let shared: LocalDatabase | null = null;

/** Backs up now if today has no copy, and keeps checking while the app stays open. */
function keepBackups(file: string) {
  if (file === ':memory:') return;
  const run = () => {
    try { backupDatabase(file); } catch (error) { console.error('Database backup failed:', error); }
  };
  run();
  setInterval(run, 60 * 60_000).unref();
}

/** The one database of this process, opened on first use. */
export function getDatabase(): LocalDatabase {
  if (!shared) {
    const file = process.env.YG_DB_FILE ?? join(dataDir(), 'yg.db');
    shared = new LocalDatabase(new Engine(file));
    keepBackups(file);
  }
  return shared;
}
