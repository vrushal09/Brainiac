import { describe, expect, it } from 'vitest';
import {
  githubActionSchema,
  githubIssueSyncConfigSchema,
  githubStateForCategory,
  mapGithubIssueStatus,
  normalizeStatusKey,
  shouldSyncGithubStatusToBrainiac,
} from './github.js';
import type { WorkflowStatus } from './model.js';

const STATUSES: WorkflowStatus[] = [
  { id: 's-backlog', teamId: 't1', name: 'Backlog', category: 'backlog', color: '#888888', position: 0, description: '' },
  { id: 's-todo', teamId: 't1', name: 'Todo', category: 'unstarted', color: '#999999', position: 1, description: '' },
  { id: 's-progress', teamId: 't1', name: 'In Progress', category: 'started', color: '#f59e0b', position: 2, description: '' },
  { id: 's-review', teamId: 't1', name: 'In Review', category: 'started', color: '#3b82f6', position: 3, description: '' },
  { id: 's-blocked', teamId: 't1', name: 'Blocked', category: 'blocked', color: '#ef4444', position: 4, description: '' },
  { id: 's-done', teamId: 't1', name: 'Done', category: 'completed', color: '#10b981', position: 5, description: '' },
  { id: 's-canceled', teamId: 't1', name: 'Canceled', category: 'canceled', color: '#6b7280', position: 6, description: '' },
];

describe('normalizeStatusKey', () => {
  it('normalizes hyphens, underscores, casing and spaces', () => {
    expect(normalizeStatusKey('In-Progress')).toBe('in progress');
    expect(normalizeStatusKey('  in_review  ')).toBe('in review');
    expect(normalizeStatusKey('In   Progress')).toBe('in progress');
  });
});

describe('mapGithubIssueStatus', () => {
  it('maps open, closed (completed), and closed (not_planned) by default', () => {
    expect(mapGithubIssueStatus({ state: 'open' }, STATUSES)?.id).toBe('s-todo');
    expect(mapGithubIssueStatus({ state: 'closed', stateReason: 'completed' }, STATUSES)?.id).toBe('s-done');
    expect(mapGithubIssueStatus({ state: 'closed', stateReason: null }, STATUSES)?.id).toBe('s-done');
    expect(mapGithubIssueStatus({ state: 'closed', stateReason: 'not_planned' }, STATUSES)?.id).toBe('s-canceled');
  });

  it('matches GitHub labels to same-named Brainiac statuses when open', () => {
    expect(mapGithubIssueStatus({ state: 'open', labels: ['bug', 'in-progress'] }, STATUSES)?.id).toBe('s-progress');
    expect(mapGithubIssueStatus({ state: 'open', labels: ['In Review'] }, STATUSES)?.id).toBe('s-review');
    expect(mapGithubIssueStatus({ state: 'open', labels: ['blocked'] }, STATUSES)?.id).toBe('s-blocked');
    expect(mapGithubIssueStatus({ state: 'open', labels: ['wip'] }, STATUSES)?.id).toBe('s-progress');
  });

  it('prefers explicit statusMap overrides for state and labels', () => {
    const map = {
      openStatusId: 's-backlog',
      closedStatusId: 's-review',
      notPlannedStatusId: 's-backlog',
      labelStatusMap: { 'needs-review': 's-review' },
    };
    expect(mapGithubIssueStatus({ state: 'open' }, STATUSES, map)?.id).toBe('s-backlog');
    expect(mapGithubIssueStatus({ state: 'open', labels: ['needs-review'] }, STATUSES, map)?.id).toBe('s-review');
    expect(mapGithubIssueStatus({ state: 'closed', stateReason: 'completed' }, STATUSES, map)?.id).toBe('s-review');
    expect(mapGithubIssueStatus({ state: 'closed', stateReason: 'not_planned' }, STATUSES, map)?.id).toBe('s-backlog');
  });

  it('ignores labels when the GitHub issue is closed', () => {
    expect(mapGithubIssueStatus({ state: 'closed', stateReason: 'completed', labels: ['in-progress'] }, STATUSES)?.id).toBe('s-done');
  });

  it('returns null when the project has no statuses', () => {
    expect(mapGithubIssueStatus({ state: 'open' }, [])).toBeNull();
  });
});

describe('githubStateForCategory', () => {
  it('maps Brainiac status categories back to GitHub states', () => {
    expect(githubStateForCategory('completed')).toEqual({ state: 'closed', state_reason: 'completed' });
    expect(githubStateForCategory('canceled')).toEqual({ state: 'closed', state_reason: 'not_planned' });
    expect(githubStateForCategory('unstarted')).toEqual({ state: 'open', state_reason: 'reopened' });
    expect(githubStateForCategory('started')).toEqual({ state: 'open', state_reason: 'reopened' });
    expect(githubStateForCategory('backlog')).toEqual({ state: 'open', state_reason: 'reopened' });
    expect(githubStateForCategory('blocked')).toEqual({ state: 'open', state_reason: 'reopened' });
  });
});

describe('shouldSyncGithubStatusToBrainiac', () => {
  it('returns true for new issues and when state, reason, or labels change', () => {
    expect(shouldSyncGithubStatusToBrainiac(null, { state: 'open' })).toBe(true);
    expect(shouldSyncGithubStatusToBrainiac({ state: 'open', stateReason: null, labels: ['bug'] }, { state: 'open', stateReason: null, labels: ['bug'] })).toBe(false);
    expect(shouldSyncGithubStatusToBrainiac({ state: 'open', stateReason: null, labels: ['bug'] }, { state: 'closed', stateReason: 'completed', labels: ['bug'] })).toBe(true);
    expect(shouldSyncGithubStatusToBrainiac({ state: 'open', stateReason: null, labels: ['bug'] }, { state: 'open', stateReason: null, labels: ['bug', 'in-progress'] })).toBe(true);
    expect(shouldSyncGithubStatusToBrainiac({ state: 'closed', stateReason: 'completed', labels: [] }, { state: 'closed', stateReason: 'not_planned', labels: [] })).toBe(true);
  });
});

describe('schemas', () => {
  it('validates syncIssues action and sync config', () => {
    expect(githubActionSchema.parse({ action: 'syncIssues', workspaceId: 'ws_1', teamId: 't_1' })).toEqual({
      action: 'syncIssues',
      workspaceId: 'ws_1',
      teamId: 't_1',
    });
    expect(githubIssueSyncConfigSchema.parse({})).toEqual({
      enabled: true,
      statusMap: {},
    });
  });
});
