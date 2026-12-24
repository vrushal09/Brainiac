/** ImageKit's REST API (https://imagekit.io/docs): private uploads, signed downloads, deletes. */
import { createHmac } from 'node:crypto';
import type { CloudConfig } from './config.js';

type ImageKit = NonNullable<CloudConfig['imagekit']>;

export const FOLDER = '/brainiac';

const basic = (config: ImageKit) => `Basic ${Buffer.from(`${config.privateKey}:`).toString('base64')}`;

export async function ikUpload(config: ImageKit, fileName: string, bytes: Buffer): Promise<{ fileId: string; filePath: string }> {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)]), fileName);
  form.set('fileName', fileName);
  form.set('folder', FOLDER);
  form.set('useUniqueFileName', 'false');
  form.set('isPrivateFile', 'true');
  const res = await fetch('https://upload.imagekit.io/api/v1/files/upload', { method: 'POST', headers: { Authorization: basic(config) }, body: form });
  if (!res.ok) throw new Error(`ImageKit refused the upload (${res.status}): ${await res.text()}`);
  const { fileId, filePath } = (await res.json()) as { fileId: string; filePath: string };
  return { fileId, filePath };
}

export async function ikDelete(config: ImageKit, fileId: string): Promise<void> {
  const res = await fetch(`https://api.imagekit.io/v1/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', headers: { Authorization: basic(config) } });
  if (!res.ok && res.status !== 404) throw new Error(`ImageKit refused the delete (${res.status})`);
}

/** A link to a private file that works for a few minutes. */
export function ikSignedUrl(config: ImageKit, filePath: string, now = Date.now()): string {
  const path = encodeURI(filePath.replace(/^\/+/, ''));
  const expires = Math.floor(now / 1000) + 300;
  const signature = createHmac('sha1', config.privateKey).update(`${path}${expires}`).digest('hex');
  return `${config.urlEndpoint}${path}?ik-t=${expires}&ik-s=${signature}`;
}

export async function ikDownload(config: ImageKit, filePath: string): Promise<Buffer> {
  const res = await fetch(ikSignedUrl(config, filePath));
  if (!res.ok) throw new Error(`ImageKit download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}
