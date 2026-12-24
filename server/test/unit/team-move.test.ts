import { describe, expect, it } from 'vitest';
import type { Engine } from '@brainiac/localdb/engine';
import type { Rest } from '../../src/cloud/rest.js';
import { createTeamSync } from '../../src/cloud/team-sync.js';

/** Just what a sync asks of the local copy before and after the check. */
function setup(inCloud: boolean) {
  const meta = new Map<string, string>([['feed:w1', '123']]);
  const calls: string[] = [];
  const engine = {
    meta: (k: string) => meta.get(k) ?? '',
    setMeta: (k: string, v: string) => void meta.set(k, v),
    under: (p: string) => (p === 'users/u/memberships' ? ['users/u/memberships/w1'] : []),
    unsent: () => new Set<string>(),
    nextCommit: () => { calls.push('upload'); return null; },
    applyRemote: () => calls.push('apply'),
  } as unknown as Engine;
  const remote = {
    get: async (p: string) => (inCloud && p === 'workspaces/w1/members/u' ? { role: 'member' } : null),
    query: async () => { calls.push('query'); return []; },
  } as unknown as Rest;
  return { meta, calls, sync: createTeamSync(engine, remote, 'u', () => {}, 'new-project') };
}

describe('moving to another cloud project', () => {
  it('leaves this PC alone while the new project lacks its workspaces', async () => {
    const { meta, calls, sync } = setup(false);
    await sync.sync();
    expect(calls).toEqual([]);
    expect(meta.get('project')).toBeUndefined();
    expect(meta.get('feed:w1')).toBe('123');
  });

  it('syncs once they are there', async () => {
    const { meta, calls, sync } = setup(true);
    await sync.sync();
    expect(calls).toContain('upload');
    expect(meta.get('project')).toBe('new-project');
  });
});
