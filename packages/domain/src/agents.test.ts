import { describe, expect, it } from 'vitest';
import {
  agentActionSchema, agentBranchName, agentBriefInputSchema, agentRepoInputSchema, briefReadiness, canTransitionRun,
  deviceEligible, deviceOnline, deviceUpdateSchema, emptyBrief, previewUrlFor, prNumberFromUrl, rankDevices,
  renderAgentPrompt, runnerHeartbeatSchema, runnerReportSchema, type Device,
} from './agents.js';
import { can } from './roles.js';

const device = (over: Partial<Device> = {}): Device => ({
  id: 'mac', name: 'Mac mini', adapter: 'paradev', maxConcurrent: 2, allowedUserIds: [], paused: false,
  repos: { r1: { paradevProjectId: 'p1', path: null } }, createdBy: 'u', createdAt: 0, updatedAt: 0, tokenPrefix: 'ygd_x',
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

describe('brief readiness', () => {
  const issue = { title: 'Fix the login redirect', description: '' };
  it('requires goal, acceptance criteria and a repository', () => {
    const r = briefReadiness(emptyBrief(), issue);
    expect(r.ready).toBe(false);
    expect(r.checks.filter((c) => !c.ok && c.required).map((c) => c.key)).toEqual(['goal', 'acceptance', 'repo']);
  });
  it('is ready with the required fields even without advice items', () => {
    const brief = { ...emptyBrief(), goal: 'Users land back on the page they came from', acceptanceCriteria: ['Redirects to ?next'], repoId: 'r1' };
    const r = briefReadiness(brief, issue);
    expect(r.ready).toBe(true);
    expect(r.checks.find((c) => c.key === 'testPlan')?.ok).toBe(false);
  });
  it('rejects a short title', () => {
    const brief = { ...emptyBrief(), goal: 'x'.repeat(30), acceptanceCriteria: ['a'], repoId: 'r1' };
    expect(briefReadiness(brief, { title: 'Fix', description: '' }).ready).toBe(false);
  });
});

describe('schemas', () => {
  it('fills brief defaults and rejects unknown fields and non-https references', () => {
    expect(agentBriefInputSchema.parse({}).agent).toBe('claude');
    expect(() => agentBriefInputSchema.parse({ extra: 1 })).toThrow();
    expect(() => agentBriefInputSchema.parse({ references: [{ label: 'x', url: 'http://example.com' }] })).toThrow();
    expect(() => agentBriefInputSchema.parse({ baseBranch: '../main' })).toThrow();
    expect(agentBriefInputSchema.parse({ baseBranch: 'release/1.2' }).baseBranch).toBe('release/1.2');
  });
  it('validates repository preview templates and prefixes', () => {
    const base = { name: 'Web', repoUrl: 'https://github.com/acme/web' };
    expect(agentRepoInputSchema.parse(base).branchPrefix).toBe('yg/');
    expect(() => agentRepoInputSchema.parse({ ...base, previewUrlTemplate: 'https://x--{nope}.web.app' })).toThrow();
    expect(() => agentRepoInputSchema.parse({ ...base, previewUrlTemplate: 'http://{pr}.example.com' })).toThrow();
    expect(() => agentRepoInputSchema.parse({ ...base, branchPrefix: 'yg' })).toThrow();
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
    expect(agentBranchName('yg/', 'ENG-12', 'Fix: login redirect (Safari) — again!')).toBe('yg/eng-12-fix-login-redirect-safari-again');
    expect(agentBranchName('', 'ENG-1', '???')).toBe('eng-1');
    expect(agentBranchName('yg/', 'ENG-1', 'x'.repeat(200)).length).toBeLessThanOrEqual(80);
  });
  it('expands preview templates only when every token resolves', () => {
    const vars = { branch: 'yg/eng-12-fix', identifier: 'ENG-12', pr: 42 };
    expect(previewUrlFor('https://web--pr{pr}.web.app', vars)).toBe('https://web--pr42.web.app/');
    expect(previewUrlFor('https://{branchSlug}.preview.example.com', vars)).toBe('https://yg-eng-12-fix.preview.example.com/');
    expect(previewUrlFor('https://web--pr{pr}.web.app', { ...vars, pr: null })).toBeNull();
    expect(previewUrlFor('', vars)).toBeNull();
  });
  it('reads PR numbers from GitHub and GitLab URLs', () => {
    expect(prNumberFromUrl('https://github.com/acme/web/pull/42')).toBe(42);
    expect(prNumberFromUrl('https://gitlab.com/acme/web/-/merge_requests/7/diffs')).toBe(7);
    expect(prNumberFromUrl('https://github.com/acme/web')).toBeNull();
  });
  it('renders a complete prompt with reporting instructions', () => {
    const brief = { ...emptyBrief(), goal: 'Users land back where they were', acceptanceCriteria: ['Redirect honors ?next', 'No open redirect'], testPlan: 'Add a unit test', repoId: 'r1' };
    const prompt = renderAgentPrompt({
      issue: { identifier: 'ENG-12', title: 'Fix login redirect', description: 'Reported by support.' },
      brief,
      repo: { name: 'Web', repoUrl: 'https://github.com/acme/web', instructions: 'Use pnpm.', setupCommand: '', testCommand: 'pnpm test', previewUrlTemplate: '' },
      run: { id: 'run1', branch: 'yg/eng-12-fix-login-redirect', baseBranch: 'main' },
      issueUrl: 'https://yg.example/w/issue/ENG-12',
      requestedBy: 'Asha',
    });
    expect(prompt).toContain('# ENG-12: Fix login redirect');
    expect(prompt).toContain('- [ ] Redirect honors ?next');
    expect(prompt).toContain('Run `pnpm test`');
    expect(prompt).toContain('yg-runner report --run run1 --status review');
    expect(prompt).toContain('## Repository conventions');
    expect(prompt).not.toContain('## Preview');
    expect(prompt).not.toMatch(/\n{3,}/);
  });
});
