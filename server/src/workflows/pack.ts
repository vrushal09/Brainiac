/**
 * A workflow's secrets, kept encrypted (AES-256-GCM) in the app's own records. The key is generated into the data
 * folder; the page can never read these records (their path starts with `_`) and the cloud never receives them.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '@brainiac/localdb/admin';
import { db } from '../core/admin.js';

const keyFile = () => join(dataDir(), 'workflow-pack.key');

function packKey(): Buffer {
  const file = keyFile();
  if (existsSync(file)) return Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  mkdirSync(dataDir(), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(file, key.toString('base64'), { mode: 0o600, flag: 'wx' });
  return key;
}

const record = (ws: string, id: string) => db.doc(`_server/workflowSecrets/packs/${ws}_${id}`);

export function seal(values: Record<string, string>): { iv: string; tag: string; data: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', packKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function open(sealed: { iv: string; tag: string; data: string }): Record<string, string> {
  const decipher = createDecipheriv('aes-256-gcm', packKey(), Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  const text = Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(text) as Record<string, string>;
}

export async function loadSecrets(ws: string, id: string): Promise<Record<string, string>> {
  const snap = await record(ws, id).get();
  if (!snap.exists) return {};
  try { return open(snap.data() as { iv: string; tag: string; data: string }); }
  catch { throw new Error('The saved secrets could not be read on this PC. Enter them again in the workflow.'); }
}

/** Saves exactly these secrets. A value left empty keeps the one already saved under that name. */
export async function saveSecrets(ws: string, id: string, entries: readonly { name: string; value: string }[]): Promise<string[]> {
  const before = await loadSecrets(ws, id);
  const next: Record<string, string> = {};
  for (const { name, value } of entries) {
    const kept = value === '' ? before[name] : value;
    if (kept === undefined) throw new Error(`Give ${name} a value`);
    next[name] = kept;
  }
  if (Object.keys(next).length === 0) await record(ws, id).delete();
  else await record(ws, id).set({ v: 1, ...seal(next) });
  return Object.keys(next);
}

export const deleteSecrets = (ws: string, id: string) => record(ws, id).delete();

/** Replaces every secret value in a text, so a report or a file never carries one. */
export function scrub(text: string, secrets: Record<string, string>): string {
  let out = text;
  for (const value of Object.values(secrets).filter((v) => v.length >= 4).sort((a, b) => b.length - a.length)) out = out.split(value).join('[secret]');
  return out;
}
