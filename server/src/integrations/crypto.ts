/**
 * Envelope for third-party API keys and webhook secrets at rest (AES-256-GCM). The key is created on first use
 * and kept in the data folder; `INTEGRATION_KEY` (32 bytes, base64) overrides it.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { localSecret } from '../platform/auth.js';

export interface Sealed { v: 1; iv: string; tag: string; data: string }

function key(): Buffer {
  const k = Buffer.from(process.env.INTEGRATION_KEY?.trim() || localSecret('integration-key'), 'base64');
  if (k.length !== 32) throw new Error('INTEGRATION_KEY must be 32 bytes, base64-encoded');
  return k;
}

/** True when credentials can be stored (used to show a clear error instead of a generic failure). */
export function encryptionConfigured(): boolean {
  try { key(); return true; } catch { return false; }
}

export function seal(plain: string, aad: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/** `aad` binds the ciphertext to its record (e.g. the integration id), so blobs can't be swapped between records. */
export function open(sealed: Sealed, aad: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('base64url');
}
