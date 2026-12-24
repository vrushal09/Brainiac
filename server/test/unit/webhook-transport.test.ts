import { EventEmitter } from 'node:events';
import type { RequestOptions } from 'node:https';
import { describe, expect, it, vi } from 'vitest';
import { destinationUrl, sendWebhook } from '../../src/webhooks/transport.js';

const https = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('node:https', () => https);

describe('webhook transport', () => {
  it('ignores the HTTP loopback override in production, including NODE_ENV=test without test mode', () => {
    const url = 'http://127.0.0.1:8422/webhook';
    const flag = { BRAINIAC_WEBHOOK_ALLOW_INSECURE_LOCAL: '1' };
    expect(destinationUrl(url, flag)).toBeNull();
    expect(destinationUrl(url, { ...flag, BRAINIAC_TEST: '0', NODE_ENV: 'production' })).toBeNull();
    expect(destinationUrl(url, { ...flag, NODE_ENV: 'test' })).toBeNull();
    expect(destinationUrl(url, { BRAINIAC_TEST: '1' })).toBeNull();
    const env = { ...flag, BRAINIAC_TEST: '1' };
    expect(destinationUrl(url, env)?.href).toBe(url);
    expect(destinationUrl('http://127.0.0.1@example.test:8422/webhook', env)).toBeNull();
    expect(destinationUrl('http://127.0.0.2:8422/webhook', env)).toBeNull();
    expect(destinationUrl('https://127.0.0.1:8443/webhook', env)).toBeNull();
  });

  it('blocks a DNS result containing any nonpublic address before opening a socket', async () => {
    const lookup = vi.fn(async () => [
      { address: '8.8.8.8', family: 4 }, { address: '::ffff:127.0.0.1', family: 6 },
    ]);
    expect(await sendWebhook('https://receiver.test./hook', 'fixture', '{}', lookup))
      .toEqual({ error: 'blocked_destination', statusCode: null });
    expect(lookup).toHaveBeenCalledExactlyOnceWith('receiver.test');
    expect(https.request).not.toHaveBeenCalled();
  });

  it('keeps the HTTPS hostname and pins the socket to a vetted DNS answer', async () => {
    const destroy = vi.fn();
    https.request.mockImplementationOnce((
      url: URL, options: RequestOptions, callback: (response: { statusCode: number; destroy: () => void }) => void,
    ) => {
      expect(url.hostname).toBe('receiver.test');
      expect(options.family).toBe(4);
      expect(options.rejectUnauthorized).not.toBe(false);
      expect(options.agent).toBe(false);
      options.lookup!('receiver.test', { family: 4 }, (error, address, family) => {
        expect(error).toBeNull();
        expect(address).toBe('8.8.8.8');
        expect(family).toBe(4);
      });
      return Object.assign(new EventEmitter(), { end: () => callback({ statusCode: 204, destroy }) });
    });
    const lookup = vi.fn(async () => [
      { address: '8.8.8.8', family: 4 }, { address: '2606:4700::1111', family: 6 },
    ]);
    expect(await sendWebhook('https://receiver.test/hook', 'fixture', '{}', lookup))
      .toEqual({ error: null, statusCode: 204 });
    expect(lookup).toHaveBeenCalledExactlyOnceWith('receiver.test');
    expect(destroy).toHaveBeenCalledOnce();
  });
});
