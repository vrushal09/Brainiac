import type { AgentRun } from '@yg/domain';
import { describe, expect, it } from 'vitest';
import { mobileRunReplyBlocker, type MobileWorkspaceContext } from '@/data/firestore-sync';
import { isNewerVersion } from '@/lib/updater';
import { avatarColor, initials, randomId, timeAgo } from '@/lib/utils';

function mockWorkspace(role: 'owner' | 'admin' | 'member' | 'guest' | 'viewer', pausedAt: number | null = null): MobileWorkspaceContext {
  const me = {
    userId: 'u-me',
    role,
    customRoleId: null,
    displayName: 'Me',
    email: 'me@example.test',
    photoURL: null,
    joinedAt: 1,
    teamIds: ['t1'],
    deactivated: false,
  };
  return {
    workspace: {
      id: 'ws-1',
      name: 'Acme',
      slug: 'acme',
      kind: 'organization',
      ownerId: 'u-owner',
      createdAt: 1,
      updatedAt: 1,
      schemaVersion: 1,
      pausedAt,
      settings: {
        joinPolicy: 'invite_only',
        allowedDomains: [],
        defaultRole: 'member',
        logoUrl: null,
        terminology: {},
        features: {},
        trashRetentionDays: 30,
      },
    },
    me,
    isAdmin: role === 'owner' || role === 'admin',
    members: [me],
    memberById: new Map([[me.userId, me]]),
    teams: [],
    teamById: new Map(),
    statuses: [],
    statusById: new Map(),
    labels: [],
    labelById: new Map(),
  };
}

function mockRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: 'run-1',
    issueId: 'iss-1',
    identifier: 'PRJ-1',
    issueTitle: 'Add mobile push alerts',
    teamId: 't1',
    teamPrivate: false,
    repoId: 'repo-1',
    repoName: 'brainiac',
    candidateDeviceIds: ['dev-1'],
    deviceId: 'dev-1',
    deviceName: 'My PC',
    requestedBy: 'u-me',
    runAsUserId: 'u-me',
    runAsEmail: 'me@example.test',
    agent: 'claude',
    model: null,
    effort: null,
    branch: 'yg/prj-1-add-mobile-push-alerts',
    baseBranch: 'main',
    status: 'running',
    attempt: 1,
    prUrl: null,
    previewUrl: null,
    chat: true,
    waiting: true,
    pendingInput: false,
    messageCount: 2,
    summary: null,
    error: null,
    externalId: null,
    externalUrl: null,
    via: 'web',
    createdAt: 100,
    updatedAt: 200,
    claimedAt: 110,
    startedAt: 120,
    finishedAt: null,
    leaseExpiresAt: null,
    cancelRequestedAt: null,
    ...overrides,
  };
}

describe('Brainiac Mobile utilities & companion permissions', () => {
  it('formats initials, deterministic colors, ids and relative times', () => {
    expect(initials('Vrushal Mehta')).toBe('VM');
    expect(initials('Brainiac')).toBe('BR');
    expect(avatarColor('ws-1')).toMatch(/^#[0-9A-F]{6}$/i);
    expect(randomId(20)).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(timeAgo(Date.now() - 10_000)).toBe('now');
    expect(timeAgo(Date.now() - 5 * 60_000)).toBe('5m');
  });

  it('allows the run developer or admin to chat with an ongoing/waiting/failed task, and blocks viewers or closed PRs', () => {
    const memberWs = mockWorkspace('member');
    const viewerWs = mockWorkspace('viewer');
    const adminWs = mockWorkspace('admin');

    expect(mobileRunReplyBlocker(memberWs, mockRun())).toBeNull();
    expect(mobileRunReplyBlocker(memberWs, mockRun({ status: 'failed' }))).toBeNull();
    expect(mobileRunReplyBlocker(viewerWs, mockRun())).toMatch(/Only Me or an admin/);
    expect(mobileRunReplyBlocker(memberWs, mockRun({ runAsUserId: 'someone-else' }))).toMatch(/Only the developer or an admin/);
    expect(mobileRunReplyBlocker(adminWs, mockRun({ runAsUserId: 'someone-else' }))).toBeNull();
    expect(mobileRunReplyBlocker(memberWs, mockRun({ chat: false }))).toMatch(/Live chat is not enabled/);
    expect(
      mobileRunReplyBlocker(
        memberWs,
        mockRun({
          status: 'review',
          pr: {
            number: 1,
            url: 'https://github.com/a/b/pull/1',
            base: 'main',
            headSha: 'abc',
            state: 'merged',
            checks: 'passing',
            mergeableState: 'clean',
            updatedAt: 1,
          },
        }),
      ),
    ).toMatch(/already closed/);
    expect(mobileRunReplyBlocker(mockWorkspace('member', Date.now()), mockRun())).toMatch(/paused/);
  });

  it('compares mobile release versions accurately', () => {
    expect(isNewerVersion('0.1.94', '0.1.93', 94, 93)).toBe(true);
    expect(isNewerVersion('0.1.93', '0.1.93', 93, 93)).toBe(false);
    expect(isNewerVersion('0.1.92', '0.1.93', 92, 93)).toBe(false);
    expect(isNewerVersion('0.2.0', '0.1.999')).toBe(true);
    expect(isNewerVersion('0.1.93', '0.1.93', 94, 93)).toBe(true);
  });
});
