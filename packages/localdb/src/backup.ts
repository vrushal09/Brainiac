/**
 * Daily copies of the database in `backups/` beside it, so a change to the app or a damaged file cannot take
 * the only copy of what the user added. Uploaded files are copied to `backups/files` and never removed there.
 * To restore: close Brainiac, copy a backup over `brainiac.db`, and delete
 * `brainiac.db-wal` and `brainiac.db-shm`.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const BACKUPS_KEPT = 30;
// Copies made before the rename are counted and rotated with the new ones.
const NAME = /^[a-z]+-\d{4}-\d{2}-\d{2}\.db$/;
const day = (name: string) => name.slice(-13);

/** Copies `file` to today's backup unless there is one already. Returns the new backup's path, or null. */
export function backupDatabase(file: string, now = new Date(), keep = BACKUPS_KEPT): string | null {
  if (!existsSync(file)) return null;
  const folder = join(dirname(file), 'backups');
  const files = join(dirname(file), 'files');
  // Only files not copied yet; one deleted in the app stays here.
  if (existsSync(files)) cpSync(files, join(folder, 'files'), { recursive: true, force: false });
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const target = join(folder, `brainiac-${today}.db`);
  // One copy a day, whichever name it was made under.
  if (existsSync(folder) && readdirSync(folder).some((n) => NAME.test(n) && day(n) === `${today}.db`.slice(-13))) return null;
  mkdirSync(folder, { recursive: true });
  const partial = `${target}.partial`;
  rmSync(partial, { force: true });
  const db = new DatabaseSync(file);
  try {
    // A consistent copy, including what is still in the write-ahead log. Fails on a damaged database.
    db.prepare('VACUUM INTO ?').run(partial);
  } finally {
    db.close();
  }
  renameSync(partial, target);
  // Only after a good copy, so failures never remove older backups.
  for (const old of readdirSync(folder).filter((n) => NAME.test(n)).sort((a, b) => day(a).localeCompare(day(b))).slice(0, -keep)) rmSync(join(folder, old), { force: true });
  return target;
}
