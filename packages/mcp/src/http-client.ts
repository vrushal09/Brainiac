import { operationEntries, type Result, type YgClient } from './contracts.js';
import { YgError } from './tools.js';

export function createHttpClient(baseUrl: string, token: string, request: typeof fetch = fetch): YgClient {
  const base = new URL(baseUrl);
  if (base.username || base.password || base.search || base.hash || !(
    base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  )) throw new Error('YG_API_URL must use HTTPS or loopback HTTP');
  if (!/^ygp_[A-Za-z0-9_.-]+$/.test(token)) throw new Error('YG_API_TOKEN must contain a Brainiac personal access token');
  const prefix = base.href.replace(/\/$/, '');
  return Object.fromEntries(operationEntries().map(([name, route]) => [name, async (input: Record<string, unknown>) => {
    const path = route.path.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(String(input[key])));
    const url = new URL(prefix + path);
    for (const key of Object.keys(route.query.shape)) {
      if (input[key] !== undefined) url.searchParams.set(key, String(input[key]));
    }
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json', 'x-yg-agent': 'mcp' };
    const body = route.method === 'GET' ? undefined
      : JSON.stringify(Object.fromEntries(Object.keys(route.body.shape).map((key) => [key, input[key]])));
    const response = await request(url, {
      method: route.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    const envelope = await response.json().catch(() => null) as (Result & { error?: { code: string; message: string } }) | null;
    if (!response.ok || !envelope || !('data' in envelope)) {
      throw new YgError(envelope?.error?.code ?? 'http-error', envelope?.error?.message ?? `Brainiac API returned HTTP ${response.status}`);
    }
    return envelope;
  }])) as unknown as YgClient;
}
