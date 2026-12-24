import { describe, expect, it } from 'vitest';
import {
  agentActionSchema, agentBranchName, agentPrioritySchema, agentRepoInputSchema, canTransitionRun,
  deviceEligible, deviceOnline, deviceUpdateSchema, normalizeAgentPriority, pickAgentByPriority, previewUrlFor, prNumberFromUrl, rankDevices,
  renderAgentPrompt, runnerHeartbeatSchema, runnerReportSchema, type Device,
} from './agents.js';
import { can } from './roles.js';

const device = (over: Partial<Device> = {}): Device => ({
  id: 'mac', name: 'Mac mini', adapter: 'paradev', maxConcurrent: 2, allowedUserIds: [], paused: false,
  repos: { r1: { paradevProjectId: 'p1', path: null } }, createdBy: 'u', createdAt: 0, updatedAt: 0, tokenPrefix: 'brd_x',
  lastSeenAt: 1_000_000, runnerVersion: '0.1.0', hostname: 'mac', platform: 'darwin', agents: ['claude'],
  localProjects: [], accounts: [], selectedAccounts: {}, runAsEmails: ['dev@example.com'], allowAnyUser: false, activeRunIds: [], ...over,
});
const need = { repoId: 'r1', runAsUserId: 'u1', runAsEmail: 'Dev@Example.com', agent: 'claude' as const, deviceId: null };

describe('agent permissions', () => {
  it('lets members run agents and only admins manage devices', () => {
    expect(can('member', 'agents.run')).toBe(true);
    expect(can('member', 'agents.manage')).toBe(false);
    expect(can('admin', 'agents.manage')).toBe(true);
    expect(can('guest', 'agents.run')).toBe(false);
    expect(can('viewer', 'agents.run')).toBe(false);
  });
});

describe('schemas', () => {
  it('validates repository preview templates and prefixes', () => {
    const base = { name: 'Web', repoUrl: 'https://github.com/acme/web' };
    expect(agentRepoInputSchema.parse(base).branchPrefix).toBe('brainiac/');
    expect(() => agentRepoInputSchema.parse({ ...base, previewUrlTemplate: 'https://x--{nope}.web.app' })).toThrow();
    expect(() => agentRepoInputSchema.parse({ ...base, previewUrlTemplate: 'http://{pr}.example.com' })).toThrow();
    expect(() => agentRepoInputSchema.parse({ ...base, branchPrefix: 'brainiac' })).toThrow();
    expect(agentRepoInputSchema.parse({ ...base, previewUrlTemplate: 'https://web--pr{pr}.web.app' }).previewUrlTemplate).toBe('https://web--pr{pr}.web.app');
  });
  it('bounds device updates and runner payloads', () => {
    expect(() => deviceUpdateSchema.parse({})).toThrow();
    expect(() => deviceUpdateSchema.parse({ maxConcurrent: 99 })).toThrow();
    expect(() => deviceUpdateSchema.parse({ repos: { r1: { path: 'relative/path' } } })).toThrow();
    expect(deviceUpdateSchema.parse({ repos: { r1: { path: '~/code/web' } } }).repos?.r1?.paradevProjectId).toBeNull();
    expect(deviceUpdateSchema.parse({ repos: { r1: { path: 'D:\\code\\web' } } }).repos?.r1?.path).toBe('D:\\code\\web');
    expect(runnerHeartbeatSchema.parse({ runnerVersion: '1', hostname: 'h', platform: 'darwin' }).allowAnyUser).toBe(false);
    expect(() => runnerReportSchema.parse({})).toThrow();
    expect(() => runnerReportSchema.parse({ status: 'canceled' })).toThrow();
    expect(() => runnerReportSchema.parse({ prUrl: 'javascript:alert(1)' })).toThrow();
  });
  it('parses callable actions', () => {
    expect(agentActionSchema.parse({ action: 'startRun', workspaceId: 'w', issueId: 'i' }).action).toBe('startRun');
    expect(() => agentActionSchema.parse({ action: 'startRun', workspaceId: 'w' })).toThrow();
    expect(agentActionSchema.parse({ action: 'setAgentPriority', workspaceId: 'w', priority: ['antigravity', 'claude', 'codex'] }).action).toBe('setAgentPriority');
    expect(() => agentPrioritySchema.parse(['claude', 'claude'])).toThrow();
    expect(() => agentPrioritySchema.parse([])).toThrow();
  });
  it('normalizes and picks agents in priority order', () => {
    expect(normalizeAgentPriority(['antigravity'])).toEqual(['antigravity', 'claude', 'codex']);
    expect(normalizeAgentPriority(null, 'antigravity')).toEqual(['antigravity', 'claude', 'codex']);
    expect(normalizeAgentPriority(['antigravity', 'codex', 'claude'])).toEqual(['antigravity', 'codex', 'claude']);
    expect(pickAgentByPriority(['antigravity', 'claude', 'codex'], { available: ['claude', 'codex'] })).toBe('claude');
    expect(pickAgentByPriority(['antigravity', 'claude', 'codex'], { available: ['antigravity', 'claude', 'codex'], exclude: ['antigravity'] })).toBe('claude');
    expect(pickAgentByPriority(['antigravity', 'codex', 'claude'], { available: ['claude', 'codex'], exclude: ['codex'] })).toBe('claude');
    expect(pickAgentByPriority(['antigravity', 'claude', 'codex'], { available: ['claude'], exclude: ['claude'] })).toBeNull();
  });
});

describe('run lifecycle', () => {
  it('only allows forward transitions', () => {
    expect(canTransitionRun('queued', 'starting')).toBe(true);
    expect(canTransitionRun('running', 'review')).toBe(true);
    expect(canTransitionRun('review', 'running')).toBe(true);
    expect(canTransitionRun('failed', 'running')).toBe(false);
    expect(canTransitionRun('canceled', 'review')).toBe(false);
    expect(canTransitionRun('queued', 'review')).toBe(false);
  });
});

describe('devices', () => {
  it('knows when a device is online', () => {
    expect(deviceOnline({ lastSeenAt: 1000 }, 60_000)).toBe(true);
    expect(deviceOnline({ lastSeenAt: 1000 }, 200_000)).toBe(false);
    expect(deviceOnline({ lastSeenAt: null }, 0)).toBe(false);
  });
  it('checks repository mapping, developer identity and allow list', () => {
    expect(deviceEligible(device(), need).ok).toBe(true);
    expect(deviceEligible(device({ repos: {} }), need)).toEqual({ ok: false, reason: 'Repository has no Paradev project on this device' });
    expect(deviceEligible(device({ adapter: 'command', repos: {} }), need).ok).toBe(true); // it clones the repository itself
    expect(deviceEligible(device({ runAsEmails: [], createdBy: need.runAsUserId }), need).ok).toBe(true); // the person who connected it
    expect(deviceEligible(device({ personal: true, allowAnyUser: true }), need).ok).toBe(false); // a member’s own PC runs only their work
    expect(deviceEligible(device({ runAsEmails: [] }), need).ok).toBe(false);
    expect(deviceEligible(device({ runAsEmails: [], allowAnyUser: true }), need).ok).toBe(true);
    expect(deviceEligible(device({ allowedUserIds: ['other'] }), need).ok).toBe(false);
    expect(deviceEligible(device({ paused: true }), need).ok).toBe(false);
    expect(deviceEligible(device({ agents: ['codex'] }), need).ok).toBe(false);
  });
  it('ranks online devices with free capacity first and honors pinning', () => {
    const at = 1_000_000;
    const busy = device({ id: 'busy', name: 'A', activeRunIds: ['x', 'y'] });
    const free = device({ id: 'free', name: 'B' });
    const offline = device({ id: 'off', name: 'C', lastSeenAt: null });
    const noRepo = device({ id: 'none', repos: {} });
    const ranked = rankDevices([offline, busy, noRepo, free], need, at);
    expect(ranked.candidates.map((d) => d.id)).toEqual(['free', 'busy', 'off']);
    expect(ranked.rejected.map((r) => r.device.id)).toEqual(['none']);
    expect(rankDevices([busy, free], { ...need, deviceId: 'busy' }, at).candidates.map((d) => d.id)).toEqual(['busy']);
  });
});

describe('branches, previews and prompts', () => {
  it('builds git-safe branch names', () => {
    expect(agentBranchName('brainiac/', 'ENG-12', 'Fix: login redirect (Safari) — again!')).toBe('brainiac/eng-12-fix-login-redirect-safari-again');
    expect(agentBranchName('', 'ENG-1', '???')).toBe('eng-1');
    expect(agentBranchName('brainiac/', 'ENG-1', 'x'.repeat(200)).length).toBeLessThanOrEqual(80);
  });
  it('expands preview templates only when every token resolves', () => {
    const vars = { branch: 'brainiac/eng-12-fix', identifier: 'ENG-12', pr: 42 };
    expect(previewUrlFor('https://web--pr{pr}.web.app', vars)).toBe('https://web--pr42.web.app/');
    expect(previewUrlFor('https://{branchSlug}.preview.example.com', vars)).toBe('https://brainiac-eng-12-fix.preview.example.com/');
    expect(previewUrlFor('https://web--pr{pr}.web.app', { ...vars, pr: null })).toBeNull();
    expect(previewUrlFor('', vars)).toBeNull();
  });
  it('reads PR numbers from GitHub and GitLab URLs', () => {
    expect(prNumberFromUrl('https://github.com/acme/web/pull/42')).toBe(42);
    expect(prNumberFromUrl('https://gitlab.com/acme/web/-/merge_requests/7/diffs')).toBe(7);
    expect(prNumberFromUrl('https://github.com/acme/web')).toBeNull();
  });
  it('renders a complete prompt with reporting instructions', () => {
    const prompt = renderAgentPrompt({
      issue: { identifier: 'ENG-12', title: 'Fix login redirect', description: 'Reported by support.' },
      repo: { name: 'Web', repoUrl: 'https://github.com/acme/web', instructions: 'Use pnpm.', setupCommand: '', testCommand: 'pnpm test', previewUrlTemplate: '' },
      run: { id: 'run1', branch: 'brainiac/eng-12-fix-login-redirect', baseBranch: 'main' },
      issueUrl: 'https://brainiac.example/w/issue/ENG-12',
      requestedBy: 'Asha',
    });
    expect(prompt).toContain('# ENG-12: Fix login redirect');
    expect(prompt).toContain('Reported by support.');
    expect(prompt).toContain('Run `pnpm test`');
    expect(prompt).toContain('brainiac-runner report --run run1 --status review');
    expect(prompt).toContain('## Repository conventions');
    expect(prompt).not.toContain('## Preview');
    expect(prompt).not.toMatch(/\n{3,}/);
  });
});
