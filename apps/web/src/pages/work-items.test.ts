import { describe, expect, it } from 'vitest';
import type { AgentRun, Issue } from '@yg/domain';
import { workItems } from './work-items';

const issue = (id: string, over: Partial<Issue> = {}) => ({ id, identifier: id.toUpperCase(), title: id, teamId: 't1', assigneeIds: ['ann'], statusCategory: 'started', updatedAt: 1, ...over }) as Issue;
const run = (id: string, issueId: string, over: Partial<AgentRun> = {}) => ({ id, issueId, identifier: issueId, issueTitle: issueId, teamId: 't1', runAsUserId: 'ann', status: 'running', createdAt: 1, updatedAt: 1, ...over }) as AgentRun;

describe('workItems', () => {
  it('lists one row per task, questions first', () => {
    const out = workItems(
      [run('old', 'a', { status: 'failed' }), run('new', 'a', { createdAt: 2, updatedAt: 9 }), run('asks', 'b', { waiting: true }), run('rev', 'c', { status: 'review' }), run('merged', 'd', { status: 'review', pr: { state: 'merged' } as AgentRun['pr'] })],
      [issue('a'), issue('b'), issue('c'), issue('d'), issue('e'), issue('f', { statusCategory: 'unstarted' })], {},
    );
    expect(out.active.map((i) => i.key)).toEqual(['new']);
    expect(out.blocked.map((i) => i.key)).toEqual(['asks']);
    expect(out.review.map((i) => i.key)).toEqual(['rev']);
    expect(out.done.map((i) => i.key)).toEqual(['merged']);
  });
  it('never lists a task that has no agent run', () => {
    const out = workItems([], [issue('a'), issue('b', { statusCategory: 'unstarted' })], {});
    expect(Object.values(out).flat()).toHaveLength(0);
  });
  it('filters by project and person', () => {
    const runs = [run('ra', 'a'), run('rb', 'b', { teamId: 't2', runAsUserId: 'bob' })];
    const issues = [issue('a'), issue('b', { teamId: 't2', assigneeIds: ['bob'] })];
    expect(workItems(runs, issues, {}).active.map((i) => i.key).sort()).toEqual(['ra', 'rb']);
    expect(workItems(runs, issues, { teamId: 't2' }).active.map((i) => i.key)).toEqual(['rb']);
    expect(workItems(runs, issues, { userId: 'ann' }).active.map((i) => i.key)).toEqual(['ra']);
  });
});

describe('work that is not going on', () => {
  it('keeps blocked tasks out of In progress', () => {
    const out = workItems([run('r', 'a', { status: 'failed' })], [issue('a', { statusCategory: 'blocked' })], {});
    expect(out.active).toHaveLength(0);
    expect(out.blocked.map((i) => i.key)).toEqual(['r']);
  });
});

describe('workItems visibility and filters', () => {
  const runs = [run('r1', 'a', { runAsUserId: 'ann', requestedBy: 'ann' }), run('r2', 'b', { runAsUserId: 'ann', requestedBy: 'ann' })];
  const issues = [issue('a', { assigneeIds: ['ann', 'bob'], priority: 1, labelIds: ['l1'] }), issue('b', { assigneeIds: ['ann'], priority: 3, labelIds: [] })];
  it('shows admins everything and others only tasks they are assigned to', () => {
    expect(workItems(runs, issues, { viewer: { userId: 'zed', admin: true } }).active).toHaveLength(2);
    expect(workItems(runs, issues, { viewer: { userId: 'zed', admin: false } }).active).toHaveLength(0);
    expect(workItems(runs, issues, { viewer: { userId: 'bob', admin: false } }).active.map((i) => i.key)).toEqual(['r1']);
  });
  it('filters by priority, tag and date', () => {
    expect(workItems(runs, issues, { priority: 3 }).active.map((i) => i.key)).toEqual(['r2']);
    expect(workItems(runs, issues, { labelId: 'l1' }).active.map((i) => i.key)).toEqual(['r1']);
    expect(workItems(runs, issues, { since: 5 }).active).toHaveLength(0);
  });
});
