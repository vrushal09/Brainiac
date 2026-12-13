/** `npm run team:migrate -- you@example.com`, after signing in once with that account and with vBot closed. */
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { dataDir } from '@yg/localdb/admin';
import { backupDatabase } from '@yg/localdb/backup';
import { Engine } from '@yg/localdb/engine';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { Metadata } from '../platform/storage.js';
import { cloudConfig } from './config.js';
import { adminApp } from './firestore.js';
import { migrate } from './migrate.js';

const email = process.argv[2]?.toLowerCase();
const { firebase } = cloudConfig();
if (!email) throw new Error('Name your Google account: npm run team:migrate -- you@example.com');
if (!firebase?.serviceAccount) throw new Error('Set FIREBASE_SERVICE_ACCOUNT in .env and leave VBOT_TEAM_MODE unset for this one run.');

const file = process.env.YG_DB_FILE ?? join(dataDir(), 'yg.db');
console.log(`Backed up to ${backupDatabase(file) ?? '(today’s backup already exists)'}`);
const engine = new Engine(file);
const app = adminApp(firebase);
const user = await getAuth(app).getUserByEmail(email).catch(() => { throw new Error(`Sign in to vBot once with ${email} first.`); });

const folder = join(dataDir(), 'files');
const files = [];
for (const entry of await readdir(folder).catch(() => [] as string[])) {
  if (!entry.endsWith('.json')) continue;
  const meta = JSON.parse(await readFile(join(folder, entry), 'utf8')) as Metadata;
  files.push({ meta, read: () => readFile(join(folder, createHash('sha256').update(meta.name).digest('hex'))) });
}

const result = await migrate({
  firestore: getFirestore(app),
  owner: { uid: user.uid, email, displayName: user.displayName ?? email },
  docs: engine.all(),
  files,
});
console.log(`Moved ${result.documents} records and ${result.files} files.`);
if (result.skipped.length) console.log(`Already in Firestore, left alone: ${result.skipped.join(', ')}`);
if (result.failed.length) { console.error(`Not moved (run it again):\n${result.failed.join('\n')}`); process.exitCode = 1; }
process.exit();
