import { LEGACY } from '@brainiac/domain';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isPublicWebhookAddress, MAX_WEBHOOK_BODY_BYTES, publicWebhookUrl, webhookSignature } from '@brainiac/domain';

interface Address {
  address: string;
  family: number;
}
export type WebhookResolver = (hostname: string) => Promise<Address[]>;

export function destinationUrl(input: string, env: NodeJS.ProcessEnv = process.env): URL | null {
  if (env.BRAINIAC_TEST === '1' && env.BRAINIAC_WEBHOOK_ALLOW_INSECURE_LOCAL === '1'
    && /^http:\/\/127\.0\.0\.1(?::\d{1,5})?(?:[/?#]|$)/.test(input)
    && !input.includes('\\') && !Array.from(input).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) {
    return URL.parse(input);
  }
  return publicWebhookUrl(input);
}

export type DeliveryResult =
  | { statusCode: number; error: null | 'http_status' }
  | { statusCode: null; error: 'blocked_destination' | 'payload_too_large' | 'timeout' | 'network' };

function resolveBeforeDeadline(resolve: WebhookResolver, hostname: string, signal: AbortSignal) {
  return new Promise<Address[]>((done, reject) => {
    const onTimeout = () => reject(signal.reason);
    signal.addEventListener('abort', onTimeout, { once: true });
    Promise.resolve().then(() => resolve(hostname)).then(done, reject)
      .finally(() => signal.removeEventListener('abort', onTimeout));
  });
}

export async function sendWebhook(
  input: string,
  secret: string,
  body: string,
  resolve: WebhookResolver = (hostname) => lookup(hostname, { all: true }),
): Promise<DeliveryResult> {
  const url = destinationUrl(input);
  if (!url) return { statusCode: null, error: 'blocked_destination' };
  const length = Buffer.byteLength(body);
  if (length > MAX_WEBHOOK_BODY_BYTES) return { statusCode: null, error: 'payload_too_large' };
  const signal = AbortSignal.timeout(10_000);
  try {
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const literalFamily = isIP(hostname);
    const addresses = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await resolveBeforeDeadline(resolve, hostname, signal);
    const pinned = addresses[0];
    if (!pinned) return { statusCode: null, error: 'network' };
    if (url.protocol === 'https:' && addresses.some(({ address, family }) =>
      isIP(address) !== family || !isPublicWebhookAddress(address))) {
      return { statusCode: null, error: 'blocked_destination' };
    }
    const signature = await webhookSignature(secret, Date.now(), body);
    // Keep the original hostname for Host, TLS SNI and certificate verification.
    // The socket connects only to the vetted address and the client never follows redirects.
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return await new Promise<DeliveryResult>((done, reject) => {
      const req = request(url, {
        method: 'POST', agent: false, family: pinned.family, signal,
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
        headers: { 'Content-Type': 'application/json', 'Content-Length': length, 'Brainiac-Signature': signature, [LEGACY.webhookHeader]: signature },
      }, (response) => {
        const statusCode = response.statusCode!;
        done({ statusCode, error: statusCode >= 200 && statusCode < 300 ? null : 'http_status' });
        response.destroy();
      });
      req.on('error', reject);
      req.end(body);
    });
  } catch {
    return { statusCode: null, error: signal.aborted ? 'timeout' : 'network' };
  }
}
