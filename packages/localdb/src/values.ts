/** Value types, write semantics and query semantics shared by the server store and the browser client. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DocumentData = Record<string, any>;

export class Timestamp {
  constructor(private readonly ms: number) {}
  static fromMillis(ms: number) { return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
  get seconds() { return Math.floor(this.ms / 1000); }
  toMillis() { return this.ms; }
  toDate() { return new Date(this.ms); }
  valueOf() { return String(this.ms).padStart(16, '0'); }
}

export class FieldPath {
  readonly segments: string[];
  constructor(...segments: string[]) { this.segments = segments; }
  static documentId() { return new FieldPath('__name__'); }
}

export class FieldValue {
  private constructor(readonly kind: 'delete' | 'increment' | 'arrayUnion' | 'arrayRemove' | 'serverTimestamp', readonly args: unknown[] = []) {}
  static delete() { return new FieldValue('delete'); }
  static increment(n: number) { return new FieldValue('increment', [n]); }
  static arrayUnion(...items: unknown[]) { return new FieldValue('arrayUnion', items); }
  static arrayRemove(...items: unknown[]) { return new FieldValue('arrayRemove', items); }
  static serverTimestamp() { return new FieldValue('serverTimestamp'); }
  static revive(kind: FieldValue['kind'], args: unknown[]) { return new FieldValue(kind, args); }
}

const isMap = (v: unknown): v is DocumentData => {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
};

/** Plain JSON for disk and the wire: timestamps and write sentinels are tagged, `undefined` is dropped. */
export function encode(v: unknown): unknown {
  if (v instanceof Timestamp) return { $ts: v.toMillis() };
  if (v instanceof Date) return { $ts: v.getTime() };
  if (v instanceof FieldValue) return { $fv: v.kind, args: v.args.map(encode) };
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : encode(x)));
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encode(x)]));
  }
  return v;
}

export function decode(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decode);
  if (!isMap(v)) return v;
  if (typeof v.$ts === 'number') return new Timestamp(v.$ts);
  if (typeof v.$fv === 'string') return FieldValue.revive(v.$fv as FieldValue['kind'], (v.args as unknown[]).map(decode));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
}

/** A private copy, so callers can never change stored data in place. */
export function clone<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clone) as T;
  if (!isMap(v)) return v; // primitives, Timestamp
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T;
}

// ------------------------------------------------------------------ comparison

const rank = (v: unknown) => (v === null ? 0 : typeof v === 'boolean' ? 1 : typeof v === 'number' ? 2
  : v instanceof Timestamp || v instanceof Date ? 3 : typeof v === 'string' ? 4 : Array.isArray(v) ? 5 : 6);

export function compare(a: unknown, b: unknown): number {
  const byType = rank(a) - rank(b);
  if (byType) return byType;
  if (a === null) return 0;
  if (a instanceof Timestamp || a instanceof Date) {
    const ms = (x: unknown) => (x instanceof Date ? x.getTime() : (x as Timestamp).toMillis());
    return ms(a) - ms(b);
  }
  if (Array.isArray(a)) {
    const other = b as unknown[];
    for (let i = 0; i < Math.min(a.length, other.length); i++) {
      const c = compare(a[i], other[i]);
      if (c) return c;
    }
    return a.length - other.length;
  }
  if (typeof a === 'object') return compare(Object.entries(a as object).sort(), Object.entries(b as object).sort());
  return a === b ? 0 : (a as number) < (b as number) ? -1 : 1;
}

export const equal = (a: unknown, b: unknown) => compare(a, b) === 0;

const segmentsOf = (field: string | FieldPath) => (field instanceof FieldPath ? field.segments : field.split('.'));

export function readField(data: DocumentData | undefined, field: string | FieldPath): unknown {
  let cur: unknown = data;
  for (const s of segmentsOf(field)) {
    if (!isMap(cur) || !Object.hasOwn(cur, s)) return undefined;
    cur = cur[s];
  }
  return cur;
}

// ------------------------------------------------------------------ writes

function resolve(value: unknown, existing: unknown, at: number): unknown {
  if (value instanceof FieldValue) {
    if (value.kind === 'serverTimestamp') return new Timestamp(at);
    if (value.kind === 'increment') return (typeof existing === 'number' ? existing : 0) + (value.args[0] as number);
    if (value.kind === 'delete') return undefined;
    const list = Array.isArray(existing) ? [...existing] : [];
    if (value.kind === 'arrayRemove') return list.filter((x) => !value.args.some((a) => equal(a, x)));
    for (const a of value.args) if (!list.some((x) => equal(a, x))) list.push(clone(a));
    return list;
  }
  if (value instanceof Date) return new Timestamp(value.getTime());
  if (Array.isArray(value)) return value.map((x) => (x === undefined ? null : resolve(x, undefined, at)));
  if (value !== null && typeof value === 'object' && !(value instanceof Timestamp)) {
    const out: DocumentData = {};
    for (const [k, x] of Object.entries(value)) {
      const r = x === undefined ? undefined : resolve(x, isMap(existing) ? existing[k] : undefined, at);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return value;
}

export const replaceData = (next: DocumentData, previous: DocumentData | undefined, at: number) => resolve(next, previous, at) as DocumentData;

export function mergeData(previous: DocumentData | undefined, next: DocumentData, at: number): DocumentData {
  const out: DocumentData = { ...previous };
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue;
    if (isMap(v) && Object.keys(v).length) out[k] = mergeData(isMap(out[k]) ? out[k] : undefined, v, at);
    else {
      const r = resolve(v, out[k], at);
      if (r === undefined) delete out[k];
      else out[k] = r;
    }
  }
  return out;
}

/** `update`: each entry names a field path and replaces what is there. */
export function updateData(previous: DocumentData, fields: [string[], unknown][], at: number): DocumentData {
  const out = clone(previous);
  for (const [segments, value] of fields) {
    if (value === undefined) continue;
    let cur = out;
    for (const s of segments.slice(0, -1)) {
      if (!isMap(cur[s])) cur[s] = {};
      cur = cur[s] as DocumentData;
    }
    const last = segments[segments.length - 1]!;
    const r = resolve(value, cur[last], at);
    if (r === undefined) delete cur[last];
    else cur[last] = r;
  }
  return out;
}

/** Turns `update(obj)` or `update(field, value, ...)` into field entries. */
export function updateFields(args: unknown[]): [string[], unknown][] {
  const [first] = args;
  if (args.length === 1) return Object.entries(first as DocumentData).map(([k, v]) => [k.split('.'), v]);
  const out: [string[], unknown][] = [];
  for (let i = 0; i < args.length; i += 2) out.push([segmentsOf(args[i] as string | FieldPath), args[i + 1]]);
  return out;
}

// ------------------------------------------------------------------ queries

export type Operator = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'array-contains' | 'array-contains-any';
export type Direction = 'asc' | 'desc';

export interface QuerySpec {
  /** A collection path, or a collection id when `group` is set. */
  path: string;
  group?: boolean;
  filters: [string, Operator, unknown][];
  order: [string, Direction][];
  limit?: number;
  start?: { values: unknown[]; inclusive: boolean };
  select?: string[];
}

export const emptyQuery = (path: string, group = false): QuerySpec => ({ path, ...(group ? { group } : {}), filters: [], order: [] });

export const fieldName = (field: string | FieldPath) => (field instanceof FieldPath ? field.segments.join('.') : field);

export interface Row { id: string; path: string; data: DocumentData }

const valueOf = (row: Row, field: string, group: boolean | undefined) =>
  (field === '__name__' ? (group ? row.path : row.id) : readField(row.data, field));

function matches(value: unknown, op: Operator, wanted: unknown): boolean {
  if (value === undefined) return false;
  switch (op) {
    case '==': return equal(value, wanted);
    case '!=': return value !== null && !equal(value, wanted);
    case 'in': return (wanted as unknown[]).some((w) => equal(value, w));
    case 'array-contains': return Array.isArray(value) && value.some((x) => equal(x, wanted));
    case 'array-contains-any': return Array.isArray(value) && value.some((x) => (wanted as unknown[]).some((w) => equal(x, w)));
    default: {
      if (rank(value) !== rank(wanted)) return false;
      const c = compare(value, wanted);
      return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
    }
  }
}

/** Ordering fields: the explicit ones, then any inequality field, then the document name as tie-break. */
export function orderOf(q: QuerySpec): [string, Direction][] {
  const order = [...q.order];
  if (!order.length) {
    const inequality = q.filters.find(([f, op]) => f !== '__name__' && ['<', '<=', '>', '>=', '!='].includes(op));
    if (inequality) order.push([inequality[0], 'asc']);
  }
  if (!order.some(([f]) => f === '__name__')) order.push(['__name__', order.at(-1)?.[1] ?? 'asc']);
  return order;
}

export function runQuery<T extends Row>(rows: Iterable<T>, q: QuerySpec): T[] {
  const order = orderOf(q);
  let out: T[] = [];
  for (const row of rows) {
    if (q.filters.every(([f, op, w]) => matches(valueOf(row, f, q.group), op, w))
      && order.every(([f]) => valueOf(row, f, q.group) !== undefined)) out.push(row);
  }
  const against = (row: T, values: unknown[]) => {
    for (let i = 0; i < values.length && i < order.length; i++) {
      const [f, dir] = order[i]!;
      const c = compare(valueOf(row, f, q.group), values[i]);
      if (c) return dir === 'desc' ? -c : c;
    }
    return 0;
  };
  out.sort((a, b) => against(a, order.map(([f]) => valueOf(b, f, q.group))));
  if (q.start) {
    const { values, inclusive } = q.start;
    out = out.filter((row) => (inclusive ? against(row, values) >= 0 : against(row, values) > 0));
  }
  return q.limit === undefined ? out : out.slice(0, q.limit);
}

const AUTO_ID = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const autoId = () => [...crypto.getRandomValues(new Uint8Array(20))].map((b) => AUTO_ID[b % 62]).join('');
