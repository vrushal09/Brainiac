/** Background work: reactions to database and file changes, scheduled jobs and the retrying task queue. */
import { randomUUID } from 'node:crypto';
import { DocumentSnapshot, getDatabase, Timestamp, type Change, type LocalDatabase } from '@brainiac/localdb/admin';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface EventBase { id: string; time: string; params: any }
type Snapshot = DocumentSnapshot & { createTime: Timestamp; updateTime: Timestamp };
type Kind = 'written' | 'created' | 'updated';
export interface WrittenEvent extends EventBase { data?: { before: Snapshot; after: Snapshot } }
export interface CreatedEvent extends EventBase { data?: Snapshot }

export interface Trigger<E = never> {
  (event: E): Promise<unknown>;
  /** The handler itself, for calling directly. */
  run(event: E): Promise<unknown>;
  trigger: { kind: Kind; document: string; retry: boolean };
}

interface DocumentOptions { document: string; retry?: boolean; [option: string]: unknown }

const documentTrigger = <E>(kind: Kind) => (options: DocumentOptions, handler: (event: E) => unknown): Trigger<E> =>
  Object.assign(async (event: E) => handler(event), { run: async (event: E) => handler(event), trigger: { kind, document: options.document, retry: !!options.retry } });

export const onDocumentWritten = documentTrigger<WrittenEvent>('written');
export const onDocumentUpdated = documentTrigger<WrittenEvent>('updated');
export const onDocumentCreated = documentTrigger<CreatedEvent>('created');

export type Job = (() => Promise<unknown>) & { schedule: string };
export function onSchedule(options: { schedule: string; [option: string]: unknown }, handler: (event: { scheduleTime: string }) => unknown): Job {
  return Object.assign(async () => handler({ scheduleTime: new Date().toISOString() }), { schedule: options.schedule });
}

export interface ObjectEvent { data: { bucket: string; name: string; generation: string } }
export type ObjectTrigger = ((event: ObjectEvent) => Promise<unknown>) & { objectFinalized: true };
export function onObjectFinalized(_options: object, handler: (event: ObjectEvent) => unknown): ObjectTrigger {
  return Object.assign(async (event: ObjectEvent) => handler(event), { objectFinalized: true as const });
}

interface TaskOptions { retryConfig?: { maxAttempts?: number; minBackoffSeconds?: number; maxBackoffSeconds?: number; [option: string]: unknown }; [option: string]: unknown }
export type Task<T> = ((request: { data: T }) => Promise<unknown>) & { run(request: { data: T }): Promise<unknown>; task: NonNullable<TaskOptions['retryConfig']> };
export function onTaskDispatched<T>(options: TaskOptions, handler: (request: { data: T }) => unknown): Task<T> {
  return Object.assign(async (request: { data: T }) => handler(request), { run: async (request: { data: T }) => handler(request), task: options.retryConfig ?? {} });
}

// ------------------------------------------------------------------ dispatch

const pending = new Set<Promise<unknown>>();
const objectTriggers = new Set<ObjectTrigger>();
const queues = new Map<string, Task<unknown>>();
const queued = new Set<string>();

function run(name: string, attempts: number, backoffMs: (attempt: number) => number, work: () => Promise<unknown>) {
  const attempt = async (n: number): Promise<void> => {
    try {
      await work();
    } catch (error) {
      console.error(`${name} failed (attempt ${n})`, error);
      if (n >= attempts) return;
      await new Promise((done) => setTimeout(done, backoffMs(n)).unref());
      await attempt(n + 1);
    }
  };
  const promise = new Promise((done) => setImmediate(done)).then(() => attempt(1)).finally(() => pending.delete(promise));
  pending.add(promise);
}

/** Resolves once no trigger or task is running (tests use it in place of polling). */
export async function idle() {
  while (pending.size) await Promise.all(pending);
}

function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split('/');
  const got = path.split('/');
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const name = /^\{(\w+)\}$/.exec(want[i]!)?.[1];
    if (name) params[name] = got[i]!;
    else if (want[i] !== got[i]) return null;
  }
  return params;
}

function dispatch(db: LocalDatabase, triggers: [string, Trigger][], change: Change) {
  const kind = !change.before ? 'created' : !change.after ? 'deleted' : 'updated';
  for (const [name, handler] of triggers) {
    const { trigger } = handler;
    if (trigger.kind !== 'written' && trigger.kind !== kind) continue;
    const params = match(trigger.document, change.path);
    if (!params) continue;
    const ref = db.doc(change.path);
    const snap = (rec: Change['before']) => new DocumentSnapshot(ref, rec) as Snapshot;
    const event = {
      id: randomUUID(), time: new Date().toISOString(), params,
      data: trigger.kind === 'created' ? snap(change.after) : { before: snap(change.before), after: snap(change.after) },
    };
    run(name, trigger.retry ? 5 : 1, (n) => 500 * 2 ** n, () => handler(event as never));
  }
}

/** Connects every exported trigger and task to this process. Returns a function that disconnects them. */
export function startTriggers(exported: Record<string, unknown>, db: LocalDatabase = getDatabase()) {
  const triggers: [string, Trigger][] = [];
  for (const [name, value] of Object.entries(exported)) {
    if (typeof value !== 'function') continue;
    if ('trigger' in value) triggers.push([name, value as Trigger]);
    if ('task' in value) queues.set(name, value as Task<unknown>);
    if ('objectFinalized' in value) objectTriggers.add(value as ObjectTrigger);
  }
  const stop = db.engine.onChange((changes) => { for (const change of changes) dispatch(db, triggers, change); });
  return () => { stop(); objectTriggers.clear(); queues.clear(); };
}

export function objectFinalized(data: ObjectEvent['data']) {
  for (const handler of objectTriggers) run('file upload', 5, (n) => 500 * 2 ** n, () => handler({ data }));
}

/** Queues a call to an exported task; an id that is already waiting is not queued twice. */
export function enqueue(name: string, data: unknown, id: string = randomUUID()) {
  const task = queues.get(name);
  if (!task || queued.has(id)) return;
  queued.add(id);
  const { maxAttempts = 3, minBackoffSeconds = 60, maxBackoffSeconds = 3600 } = task.task;
  run(name, maxAttempts, (n) => Math.min(minBackoffSeconds * 2 ** (n - 1), maxBackoffSeconds) * 1000, () => task({ data }));
  void idle().then(() => queued.delete(id));
}

// ------------------------------------------------------------------ schedules

const DAY = 86_400_000;

/** `every N minutes`, or `M H * * *` (daily, UTC). A daily job missed while the PC was off runs at start-up. */
export function startSchedules(exported: Record<string, unknown>, db: LocalDatabase = getDatabase()) {
  const timers: NodeJS.Timeout[] = [];
  const running = new Set<string>();
  for (const [name, value] of Object.entries(exported)) {
    if (typeof value !== 'function' || !('schedule' in value)) continue;
    const job = value as Job;
    const start = async () => {
      if (running.has(name)) return;
      running.add(name);
      try { await job(); } catch (error) { console.error(`${name} failed`, error); } finally { running.delete(name); }
    };
    const minutes = /^every (\d+) minutes$/.exec(job.schedule)?.[1];
    const daily = /^(\d+) (\d+) \* \* \*$/.exec(job.schedule);
    if (minutes) timers.push(setInterval(() => void start(), Number(minutes) * 60_000));
    else if (daily) {
      const offset = (Number(daily[2]) * 60 + Number(daily[1])) * 60_000;
      const ref = db.doc(`_server/schedules/jobs/${name}`);
      const check = async () => {
        const slot = Math.floor((Date.now() - offset) / DAY);
        if ((await ref.get()).get('slot') === slot) return;
        await ref.set({ slot });
        await start();
      };
      void check();
      timers.push(setInterval(() => void check(), 60_000));
    } else throw new Error(`Unknown schedule for ${name}: ${job.schedule}`);
  }
  timers.forEach((t) => t.unref());
  return () => timers.forEach(clearInterval);
}

/** Removes expired short-lived records (rate limits, one-time codes, old run logs). */
export function sweepExpired(db: LocalDatabase = getDatabase()) {
  const now = Date.now();
  const expired = ['_server', 'workspaces', 'users'].flatMap((root) => db.engine.under(root)).filter((path) => {
    const data = db.engine.get(path)?.data;
    return data && ['expireAt', 'oauthExpireAt', 'automationRunExpireAt'].some((f) => data[f] instanceof Timestamp && (data[f] as Timestamp).toMillis() < now);
  });
  db.engine.commit(expired.map((path) => ({ type: 'delete', path })));
  return expired.length;
}
