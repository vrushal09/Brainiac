/** Firestore's REST API, called with the signed-in person's own ID token, so the security rules apply. */
import { Timestamp, type DocumentData } from '@brainiac/localdb/values';
import type { Op } from '@brainiac/localdb/engine';

/** `refused`: the rules or a precondition said no, so trying again will not help. */
export class RemoteError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
  get refused() { return [400, 403, 404, 409].includes(this.status); }
}

export type Filter = [field: string, op: 'EQUAL' | 'ARRAY_CONTAINS' | 'GREATER_THAN', value: unknown];

interface Value {
  nullValue?: null; booleanValue?: boolean; integerValue?: string; doubleValue?: number; timestampValue?: string;
  stringValue?: string; bytesValue?: string; arrayValue?: { values?: Value[] }; mapValue?: { fields?: Record<string, Value> };
}
interface Document { name: string; fields?: Record<string, Value> }

export function toValue(v: unknown, inArray = false): Value {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Timestamp) return { timestampValue: v.toDate().toISOString() };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (v instanceof Uint8Array) return { bytesValue: Buffer.from(v).toString('base64') };
  if (Array.isArray(v)) {
    const array = { arrayValue: { values: v.map((x) => toValue(x, true)) } };
    // Firestore has no arrays inside arrays, so those are wrapped.
    return inArray ? { mapValue: { fields: { $array: array } } } : array;
  }
  return { mapValue: { fields: toFields(v as DocumentData) } };
}
const toFields = (data: DocumentData) => Object.fromEntries(Object.entries(data).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toValue(x)]));

export function fromValue(v: Value): unknown {
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return Timestamp.fromMillis(Date.parse(v.timestampValue!));
  if ('bytesValue' in v) return Buffer.from(v.bytesValue!, 'base64');
  if ('arrayValue' in v) return (v.arrayValue!.values ?? []).map(fromValue);
  if ('mapValue' in v) {
    const fields = v.mapValue!.fields ?? {};
    if (fields.$array) return fromValue(fields.$array);
    return fromFields(fields);
  }
  return null;
}
const fromFields = (fields: Record<string, Value> = {}): DocumentData => Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, fromValue(x)]));

const fieldPath = (key: string) => (/^[A-Za-z_]\w*$/.test(key) ? key : `\`${key.replace(/[\\`]/g, '\\$&')}\``);

export function firestoreRest(projectId: string, idToken: () => Promise<string>, emulator = process.env.FIRESTORE_EMULATOR_HOST) {
  const database = `projects/${projectId}/databases/(default)/documents`;
  const base = `${emulator ? `http://${emulator}` : 'https://firestore.googleapis.com'}/v1/`;
  const name = (path: string) => `${database}/${path}`;
  const pathOf = (full: string) => full.slice(full.indexOf('/documents/') + '/documents/'.length);

  async function call(url: string, body?: unknown, method = body ? 'POST' : 'GET'): Promise<unknown> {
    const res = await fetch(base + url.split('/').map(encodeURIComponent).join('/').replaceAll('%3A', ':').replaceAll('%40', '@'), {
      method,
      headers: { Authorization: `Bearer ${await idToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new RemoteError(res.status, `Firestore answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  return {
    /** Writes one whole document. */
    async put(path: string, data: DocumentData) {
      await call(`${database}:commit`, { writes: [{ update: { name: name(path), fields: toFields(data) } }] });
    },

    async remove(path: string) {
      await call(name(path), undefined, 'DELETE');
    },

    async get(path: string): Promise<DocumentData | null> {
      try {
        return fromFields(((await call(name(path))) as Document).fields);
      } catch (e) {
        if (e instanceof RemoteError && e.status === 404) return null;
        throw e;
      }
    },

    /** Every document of a collection matching the filters, in pages. */
    async query(collection: string, filters: Filter[] = [], everywhere = false): Promise<{ path: string; data: DocumentData }[]> {
      const at = collection.lastIndexOf('/');
      const parent = at < 0 ? database : name(collection.slice(0, at));
      const where = filters.map(([field, op, value]) => ({ fieldFilter: { field: { fieldPath: fieldPath(field) }, op, value: toValue(value) } }));
      const out: { path: string; data: DocumentData }[] = [];
      // Firestore wants an inequality's field sorted first.
      const ranged = filters.find(([, op]) => op === 'GREATER_THAN')?.[0];
      const order = [...(ranged ? [ranged] : []), '__name__'];
      for (let last: Document | null = null; ;) {
        const rows = (await call(`${parent}:runQuery`, {
          structuredQuery: {
            from: [{ collectionId: collection.slice(at + 1), ...(everywhere ? { allDescendants: true } : {}) }],
            ...(where.length ? { where: where.length === 1 ? where[0] : { compositeFilter: { op: 'AND', filters: where } } } : {}),
            orderBy: order.map((f) => ({ field: { fieldPath: f }, direction: 'ASCENDING' })),
            ...(last ? { startAt: { before: false, values: order.map((f) => (f === '__name__' ? { referenceValue: last!.name } : last!.fields![f])) } } : {}),
            limit: 300,
          },
        })) as { document?: Document }[];
        const docs: Document[] = rows.flatMap((r) => (r.document ? [r.document] : []));
        out.push(...docs.map((d) => ({ path: pathOf(d.name), data: fromFields(d.fields) })));
        if (docs.length < 300) return out;
        last = docs.at(-1)!;
      }
    },

    /** Adds one value to a list without having to read the document first. */
    async join(path: string, field: string, value: string) {
      await call(`${database}:commit`, {
        writes: [{ transform: { document: name(path), fieldTransforms: [{ fieldPath: fieldPath(field), appendMissingElements: { values: [toValue(value)] } }] }, currentDocument: { exists: true } }],
      });
    },

    /** All of `ops` or none. `stamp` is a document that also gets the server's time in `at`. */
    async commit(ops: Op[], stamp: { path: string; data: DocumentData }[] = []) {
      const writes = ops.map((op) => (op.kind === 'delete' ? { delete: name(op.path) } : {
        // Counters are left out of the values and added to on the server instead.
        update: { name: name(op.path), fields: toFields(Object.fromEntries(Object.entries(op.data!).filter(([k]) => !op.add || !(k in op.add)))) },
        // Only what changed is written, so others' edits to other fields survive.
        ...(op.kind === 'set' ? { updateMask: { fieldPaths: op.fields!.map(fieldPath) } } : { currentDocument: { exists: false } }),
        ...(op.add ? { updateTransforms: Object.entries(op.add).map(([k, n]) => ({ fieldPath: fieldPath(k), increment: toValue(n) })) } : {}),
      }));
      const stamps = stamp.map((s) => ({
        update: { name: name(s.path), fields: toFields(s.data) },
        currentDocument: { exists: false },
        updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }],
      }));
      await call(`${database}:commit`, { writes: [...writes, ...stamps] });
    },
  };
}

export type Rest = ReturnType<typeof firestoreRest>;
