/**
 * Where data lives. An install made before the rename keeps its folder and database file exactly where they are,
 * so nothing has to be moved; a new install uses the Brainiac names.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const OLD_FOLDER = 'YG';
const OLD_DATABASE = 'yg.db';

export function dataDir(): string {
  const set = process.env.BRAINIAC_DATA_DIR ?? process.env.YG_DATA_DIR;
  if (set) return set;
  const root = process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  const old = join(root, OLD_FOLDER);
  return existsSync(old) ? old : join(root, 'Brainiac');
}

/** The local database inside a data folder. */
export function databaseFile(dir: string = dataDir()): string {
  const old = join(dir, OLD_DATABASE);
  return existsSync(old) ? old : join(dir, 'brainiac.db');
}
