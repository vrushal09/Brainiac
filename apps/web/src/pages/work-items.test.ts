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
    expect(out.active.map((i) => i.key)).toEqual(['asks', 'new', 'e']);
    expect(out.review.map((i) => i.key)).toEqual(['rev']);
    expect(out.done.map((i) => i.key)).toEqual(['merged']);
  });
  it('keeps a task in progress after its agent failed, and filters by project and person', () => {
    const runs = [run('r', 'a', { status: 'failed' })];
    const issues = [issue('a'), issue('b', { teamId: 't2', assigneeIds: ['bob'] })];
    expect(workItems(runs, issues, {}).active.map((i) => i.key)).toEqual(['a', 'b']);
    expect(workItems(runs, issues, { teamId: 't2' }).active.map((i) => i.key)).toEqual(['b']);
    expect(workItems(runs, issues, { userId: 'ann' }).active.map((i) => i.key)).toEqual(['a']);
  });
});
