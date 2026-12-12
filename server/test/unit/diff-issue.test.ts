import { describe, expect, it } from 'vitest';
import { diffIssue } from '../../src/triggers/issues.js';

describe('diffIssue (activity history)', () => {
  it('records creation', () => {
    expect(diffIssue(undefined, { title: 'a' })).toEqual([{ kind: 'created', field: null, from: null, to: null }]);
  });
  it('records changed tracked fields with from/to', () => {
    const out = diffIssue({ priority: 3, assigneeIds: ['u1'] }, { priority: 1, assigneeIds: ['u1'] });
    expect(out).toEqual([{ kind: 'updated', field: 'priority', from: 3, to: 1 }]);
  });
  it('does not copy description content into history', () => {
    expect(diffIssue({ description: 'secret v1' }, { description: 'secret v2' })).toEqual([{ kind: 'updated', field: 'description', from: null, to: null }]);
  });
  it('maps archive/restore', () => {
    expect(diffIssue({ archivedAt: null }, { archivedAt: 5 })[0]?.kind).toBe('archived');
    expect(diffIssue({ archivedAt: 5 }, { archivedAt: null })[0]?.kind).toBe('restored');
  });
  it('ignores untracked/no-op writes and deletes', () => {
    expect(diffIssue({ priority: 2 }, { priority: 2 })).toEqual([]);
    expect(diffIssue({ priority: 2 }, undefined)).toEqual([]);
  });
});
