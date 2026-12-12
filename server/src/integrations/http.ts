/**
 * Outbound HTTPS for integrations. Same SSRF policy as webhooks: public addresses only, DNS pinned to the
 * vetted address (no rebinding), no redirects, a response size cap and a deadline. Self-hosted Plane
 * origins are user-supplied, so every provider call goes through this.
 */
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isPublicWebhookAddress, publicWebhookUrl } from '@yg/domain';

export interface HttpRequest {
  url: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
}
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
}
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/** Raised for transport problems (not HTTP status codes). The message is safe to show to admins. */
export class TransportError extends Error {
  override name = 'TransportError';
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

interface RawResponse { status: number; headers: Record<string, string>; body: Buffer }

async function rawRequest(req: HttpRequest, maxBytes: number): Promise<RawResponse> {
  const url = publicWebhookUrl(req.url);
  if (!url) throw new TransportError('The integration URL must be a public HTTPS address');
  const signal = AbortSignal.timeout(25_000);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(hostname);
  let addresses: { address: string; family: number }[];
  try {
    addresses = literal ? [{ address: hostname, family: literal }] : await lookup(hostname, { all: true });
  } catch {
    throw new TransportError(`Could not resolve ${hostname}`);
  }
  const pinned = addresses[0];
  if (!pinned || addresses.some(({ address, family }) => isIP(address) !== family || !isPublicWebhookAddress(address))) {
    throw new TransportError('The integration URL must be a public HTTPS address');
  }
  const body = req.body === undefined ? undefined : Buffer.from(req.body, 'utf8');
  return new Promise<RawResponse>((done, reject) => {
    const r = httpsRequest(url, {
      method: req.method, agent: false, family: pinned.family, signal,
      lookup: (_h, _o, callback) => callback(null, pinned.address, pinned.family),
      headers: { 'User-Agent': 'YG-Integrations/1.0', Accept: 'application/json', ...req.headers, ...(body ? { 'Content-Length': String(body.length) } : {}) },
    }, (res) => {
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); reject(new TransportError('Response too large')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') headers[k.toLowerCase()] = v;
        done({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
      });
      res.on('error', () => reject(new TransportError('Connection failed')));
    });
    r.on('error', () => reject(new TransportError(signal.aborted ? 'Request timed out' : 'Connection failed')));
    r.end(body);
  });
}

export const publicHttps: Http = async (req) => {
  const res = await rawRequest(req, MAX_RESPONSE_BYTES);
  return { status: res.status, headers: res.headers, text: res.body.toString('utf8') };
};

export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export interface Download { status: number; bytes: Buffer; headers: Record<string, string> }
export type Downloader = (url: string, headers: Record<string, string>) => Promise<Download>;

/**
 * GET a file. Follows up to 3 redirects (provider file hosts redirect to signed storage URLs); every hop is
 * re-vetted as a public HTTPS address, and credentials are dropped once the origin changes.
 */
export const publicDownload: Downloader = async (start, headers) => {
  let url = start;
  let sendHeaders = headers;
  const origin = new URL(start).origin;
  for (let hop = 0; hop < 4; hop++) {
    const res = await rawRequest({ url, method: 'GET', headers: { Accept: '*/*', ...sendHeaders } }, MAX_DOWNLOAD_BYTES);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      url = new URL(res.headers.location, url).toString();
      if (new URL(url).origin !== origin) sendHeaders = {};
      continue;
    }
    return { status: res.status, bytes: res.body, headers: res.headers };
  }
  throw new TransportError('Too many redirects');
};

/** File name from Content-Disposition, else the URL's last path segment. */
export function downloadName(url: string, headers: Record<string, string>): string | null {
  const cd = headers['content-disposition'] ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
  const plain = /filename="?([^";]+)"?/i.exec(cd)?.[1];
  const raw = star ? decodeURIComponent(star) : plain ?? decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '');
  const name = raw.replace(/[/\\\p{Cc}]/gu, '').trim().slice(0, 180);
  return name || null;
}
