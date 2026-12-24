import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isPublicWebhookAddress, publicWebhookUrl } from '@brainiac/domain';

export interface Address { address: string; family: number }
export type Resolver = (hostname: string) => Promise<Address[]>;
export type FetchJson = (url: string) => Promise<unknown>;

/**
 * GETs a small JSON document from a public HTTPS URL with the webhook SSRF policy: public addresses only,
 * DNS pinned to the vetted address (no rebinding), no redirects, a size cap and a deadline.
 * Throws on any failure; callers report a generic error to the end user.
 */
export async function fetchPublicJson(
  input: string,
  { maxBytes = 5_120, timeoutMs = 5_000, resolve = (h: string) => lookup(h, { all: true }) }: { maxBytes?: number; timeoutMs?: number; resolve?: Resolver } = {},
): Promise<unknown> {
  const url = publicWebhookUrl(input);
  if (!url) throw new Error('blocked_destination');
  const signal = AbortSignal.timeout(timeoutMs);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(hostname);
  const addresses = literal ? [{ address: hostname, family: literal }] : await resolve(hostname);
  const pinned = addresses[0];
  if (!pinned || addresses.some(({ address, family }) => isIP(address) !== family || !isPublicWebhookAddress(address))) {
    throw new Error('blocked_destination');
  }
  const body = await new Promise<string>((done, reject) => {
    const req = httpsRequest(url, {
      method: 'GET', agent: false, family: pinned.family, signal,
      lookup: (_h, _o, callback) => callback(null, pinned.address, pinned.family),
      headers: { Accept: 'application/json', 'User-Agent': 'Brainiac-OAuth/1.0' },
    }, (res) => {
      if (res.statusCode !== 200) { res.destroy(); reject(new Error(`http_${res.statusCode}`)); return; }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); reject(new Error('too_large')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
  return JSON.parse(body) as unknown;
}
