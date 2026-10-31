import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR_NAME } from "@/config/constants";

export function get_data_dir(): string {
  // assistant_db sits beside assistant_web in the repo; the server always starts from assistant_web.
  return process.env.ASSISTANT_DATA_DIR || path.resolve(process.cwd(), "..", DATA_DIR_NAME);
}

export async function read_json<T>(file_name: string, fallback: T): Promise<T> {
  const target = path.join(get_data_dir(), file_name);
  try {
    const raw = await readFile(target, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    // A file Windows zero-filled or cut short (power loss, killed process) can never be read again and would
    // block every retry with "Unexpected token". Keep it aside for inspection and start from the fallback.
    if (error instanceof SyntaxError) {
      await rename(target, `${target}.corrupt-${Date.now()}`).catch(() => undefined);
      return fallback;
    }
    throw error;
  }
}

// Write to a temp file first, and flush it to disk before the rename: a crash or power loss then leaves
// either the old file or the new one, never a zero-filled one.
export async function write_json(file_name: string, value: unknown): Promise<void> {
  const target = path.join(get_data_dir(), file_name);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  const handle = await open(temp, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value, null, 2), "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, target);
}

const LOCK_WAIT_MS = 20;
const LOCK_TRIES = 250;
const LOCK_STALE_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A lock shared by the web app and the server process: whoever creates the folder first holds it.
// A lock older than LOCK_STALE_MS belongs to a process that died, so it is taken over.
async function with_lock<T>(file_name: string, run: () => Promise<T>): Promise<T> {
  const lock = `${path.join(get_data_dir(), file_name)}.lock`;
  await mkdir(path.dirname(lock), { recursive: true });
  for (let attempt = 0; attempt < LOCK_TRIES; attempt++) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) await rm(lock, { recursive: true, force: true });
      else await sleep(LOCK_WAIT_MS);
      if (attempt === LOCK_TRIES - 1) throw new Error(`could not lock ${file_name}`);
    }
  }
  try {
    return await run();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

// Read, change and write one JSON file while holding the lock, so two processes never overwrite each other.
export function update_json<T>(file_name: string, fallback: T, change: (current: T) => T | Promise<T>): Promise<T> {
  return with_lock(file_name, async () => {
    const next = await change(await read_json<T>(file_name, fallback));
    await write_json(file_name, next);
    return next;
  });
}
