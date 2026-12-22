import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine, isShared } from './engine.js';

describe('isShared', () => {
  it('shares workflows and their runs with the workspace', () => {
    expect(isShared('workspaces/w/workflows/a')).toBe(true);
    expect(isShared('workspaces/w/workflows/a/runs/r')).toBe(true);
    expect(isShared('workspaces/w/automations/a')).toBe(true);
    expect(isShared('workspaces/w/agentRepos/r')).toBe(true);
    expect(isShared('workspaces/w/agentBriefs/i')).toBe(true);
    expect(isShared('workspaces/w/agentRuns/r')).toBe(true);
    expect(isShared('workspaces/w/agentRuns/r/messages/m')).toBe(true);
    expect(isShared('workspaces/w/agentRuns/r/events/e')).toBe(true);
    expect(isShared('workspaces/w/agentRuns/r/prompt/p')).toBe(false);
    expect(isShared('workspaces/w/devices/d')).toBe(false);
  });

  it('still shares documents, which is where a workflow writes its reports', () => {
    expect(isShared('workspaces/w/documents/d')).toBe(true);
  });
});

describe('reset (another person signs in)', () => {
  it('empties the shared copy but never what only this PC has', () => {
    const engine = new Engine(join(mkdtempSync(join(tmpdir(), 'engine-reset-')), 'x.db'));
    const own = ['workspaces/w/apiTokens/a', 'workspaces/w/agentPrefs/p', 'workspaces/w/agentRuns/x/prompt/p', 'workspaces/w/devices/d', 'workspaces/w/deviceSecrets/s', '_server/workflowSecrets/packs/w_a'];
    const shared = ['workspaces/w/issues/i', 'workspaces/w/documents/d', 'workspaces/w/workflows/f', 'workspaces/w/agentRuns/x', 'workspaces/w/agentRuns/x/messages/m'];
    engine.applyRemote([...own, ...shared].map((path) => ({ path, data: { n: 1 } })));
    engine.reset();
    for (const path of own) expect(engine.get(path), path).toBeTruthy();
    for (const path of shared) expect(engine.get(path), path).toBeFalsy();
    engine.close();
  });
});

describe('signing in as someone else', () => {
  it('sets aside what the cloud may not have and gives it back to its maker', () => {
    const engine = new Engine(join(mkdtempSync(join(tmpdir(), 'engine-stash-')), 'x.db'));
    engine.setMeta('user', 'ada');
    engine.applyRemote([
      { path: 'workspaces/w/workflows/f', data: { createdBy: 'ada', name: 'Daily' } },
      { path: 'workspaces/w/workflows/f/runs/r', data: { status: 'ok' } },
      { path: 'workspaces/w/agentRepos/r', data: { name: 'app' } },
      { path: 'workspaces/w/issues/i', data: { title: 'x' } },
    ]);
    engine.reset();
    engine.setMeta('user', 'bob');
    expect(engine.get('workspaces/w/workflows/f')).toBeFalsy();
    expect(engine.get('workspaces/w/issues/i')).toBeFalsy();
    expect(engine.unstash('bob')).toBe(0);
    engine.reset();
    engine.setMeta('user', 'ada');
    expect(engine.unstash('ada')).toBe(3);
    expect(engine.get('workspaces/w/workflows/f')?.data.name).toBe('Daily');
    expect(engine.get('workspaces/w/workflows/f/runs/r')).toBeTruthy();
    expect(engine.get('workspaces/w/agentRepos/r')).toBeTruthy();
    expect(engine.get('workspaces/w/issues/i')).toBeFalsy();
    engine.close();
  });
});
