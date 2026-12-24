import { useEffect } from 'react';
import { create } from 'zustand';
import type { RepoAccess } from '@brainiac/domain';
import { api } from '@/lib/api';

const FRESH_MS = 5 * 60_000;

/** The signed-in GitHub account and what it may do on each repository, as last checked. */
const useStore = create<{ login: string | null | undefined; access: Record<string, { value: RepoAccess; at: number }> }>(() => ({ login: undefined, access: {} }));
const asking = new Set<string>();

async function check(workspaceId: string, urls: string[]) {
  const wanted = urls.filter((url) => !asking.has(url) && Date.now() - (useStore.getState().access[url]?.at ?? 0) > FRESH_MS);
  if (!wanted.length) return;
  wanted.forEach((url) => asking.add(url));
  try {
    const { login } = await api.github({ action: 'status', workspaceId }) as { login: string | null };
    const result = await api.github({ action: 'access', workspaceId, repoUrls: wanted }) as Record<string, RepoAccess>;
    const at = Date.now();
    useStore.setState((s) => ({ login, access: { ...s.access, ...Object.fromEntries(wanted.map((url) => [url, { value: result[url] ?? 'unknown', at }])) } }));
  } catch {
    // Not checked: nothing is locked on a guess.
  } finally {
    wanted.forEach((url) => asking.delete(url));
  }
}

/** Call after connecting or disconnecting GitHub. */
export const forgetRepoAccess = () => useStore.setState({ login: undefined, access: {} });

export function useRepoAccess(workspaceId: string, urls: string[]) {
  const key = urls.join(' ');
  const { login, access } = useStore();
  const checked = urls.every((url) => access[url]);
  useEffect(() => { if (key) void check(workspaceId, key.split(' ')); }, [workspaceId, key, checked]);
  return { login, of: (url: string): RepoAccess => access[url]?.value ?? 'unknown' };
}
