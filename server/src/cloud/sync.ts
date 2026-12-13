/**
 * Keeps the cloud copy of the database. The local SQLite file is the working cache: a change is committed there
 * first, noted in its outbox and then copied up, so nothing is lost while offline.
 */
import type { Engine } from '@yg/localdb/engine';
import type { DocumentData } from '@yg/localdb/values';

export interface RemoteDoc { path: string; data: DocumentData; ctime: number; mtime: number }

export interface Remote {
  /** Identifies the project, so a changed configuration uploads everything again. */
  id: string;
  /** Writes (`data`) or deletes (`null`) documents; returns the paths that could not be written. */
  write(changes: { path: string; data: DocumentData | null }[]): Promise<string[]>;
  readAll(): Promise<RemoteDoc[]>;
}

const BATCH = 400;

export function createSync(engine: Engine, remote: Remote, log: (m: string, e?: unknown) => void = console.error) {
  let running: Promise<boolean> | null = null;
  let timer: NodeJS.Timeout | null = null;

  /** Copies what is waiting; true when nothing is left. */
  async function drain(): Promise<boolean> {
    for (let after = 0; ;) {
      const items = engine.pending(BATCH, after);
      if (!items.length) return !engine.pending(1).length;
      const failed = new Set(await remote.write(items.map(({ path }) => ({ path, data: engine.get(path)?.data ?? null }))));
      engine.ack(items.filter((i) => !failed.has(i.path)));
      after = items.at(-1)!.seq;
    }
  }

  const push = (): Promise<boolean> => (running ??= drain()
    .catch((e: unknown) => { log('Cloud copy failed; it will be retried', e); return false; })
    .finally(() => { running = null; }));

  /** At start-up: upload what only this PC has, then take the cloud's copy (it may come from another PC). */
  async function start() {
    engine.track = true;
    if (engine.meta('cloud') !== remote.id) engine.markAll();
    if (await push()) {
      const docs = await remote.readAll();
      // An empty cloud never empties this PC.
      if (docs.length && !engine.pending(1).length) engine.replaceAll(docs);
      engine.setMeta('cloud', remote.id);
    }
  }

  function watch() {
    const stop = engine.onChange(() => {
      timer ??= setTimeout(() => { timer = null; void push(); }, 1000);
      timer.unref();
    });
    const retry = setInterval(() => void push(), 60_000);
    retry.unref();
    return () => { stop(); clearInterval(retry); if (timer) clearTimeout(timer); };
  }

  return { start, push, watch };
}
