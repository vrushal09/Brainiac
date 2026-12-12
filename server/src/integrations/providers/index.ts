import type { Integration } from '@yg/domain';
import { publicHttps } from '../http.js';
import { linearProvider } from './linear.js';
import { planeProvider } from './plane.js';
import type { Provider, ProviderAuth } from './types.js';

type Factory = (integration: Integration, auth: ProviderAuth) => Provider;

const factories = new Map<string, Factory>([
  ['linear', (_i, auth) => linearProvider(auth, publicHttps)],
  ['plane', (i, auth) => {
    if (!i.baseUrl || !i.workspaceSlug) throw new Error('Plane integration is missing its workspace');
    return planeProvider(auth, publicHttps, { baseUrl: i.baseUrl, workspaceSlug: i.workspaceSlug });
  }],
]);

/** Null when this process can't serve the provider (e.g. a test-only provider outside tests). */
export function providerFactory(kind: string): Factory | null {
  return factories.get(kind) ?? null;
}

/** Test hook: integration tests run the engine in-process against an in-memory provider. */
export function registerProviderForTests(kind: string, factory: Factory): void {
  if (process.env.YG_TEST === '1' && !process.env.VITEST) throw new Error('test-only');
  factories.set(kind, factory);
}
