import { describe, expect, it } from 'vitest';
import {
  buildSearchTokens,
  extractIdentifiers,
  isReviewStatusName,
  keyBetween,
  keysBetween,
  nextRecurrence,
  parseIdentifier,
  resolveBackfillReviewDate,
  shouldMoveTodoToBacklog,
  statusTransitionPatch,
  toLocalDateOnly,
  wouldCreateCycle,
} from './logic.js';
import { can, canAssignRole, memberCanSeeTeam, resolvePermissions } from './roles.js';
import { updateIssueInput } from './model.js';

describe('fractional keys', () => {
  it('orders keys between bounds', () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    const c = keyBetween(null, a);
    expect(c < a && a < b).toBe(true);
    const m = keyBetween(a, b);
    expect(a < m && m < b).toBe(true);
  });
  it('survives 2000 repeated inserts at the same spot', () => {
    let lo = keyBetween(null, null);
    const hi = keyBetween(lo, null);
    for (let i = 0; i < 2000; i++) {
      const k = keyBetween(lo, hi);
      expect(lo < k && k < hi).toBe(true);
      lo = k;
    }
    let h2 = hi;
    const l2 = keyBetween(null, null);
    for (let i = 0; i < 2000; i++) {
      const k = keyBetween(l2, h2);
      expect(l2 < k && k < h2).toBe(true);
      h2 = k;
    }
  });
  it('random inserts stay sorted', () => {
    const keys: string[] = [keyBetween(null, null)];
    for (let i = 0; i < 500; i++) {
      const idx = Math.floor(Math.random() * (keys.length + 1));
      const k = keyBetween(keys[idx - 1] ?? null, keys[idx] ?? null);
      keys.splice(idx, 0, k);
    }
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('keysBetween generates n ordered keys', () => {
    const ks = keysBetween(null, null, 10);
    expect([...ks].sort()).toEqual(ks);
  });
  it('rejects invalid bounds', () => {
    expect(() => keyBetween('b', 'a')).toThrow();
  });
});

describe('identifiers', () => {
  it('parses and extracts', () => {
    expect(parseIdentifier('eng-42')).toEqual({ teamKey: 'ENG', number: 42 });
    expect(parseIdentifier('nope')).toBeNull();
    expect(extractIdentifiers('feat/eng-12-login fixes OPS-3')).toEqual(['ENG-12', 'OPS-3']);
  });
});

describe('search tokens', () => {
  it('builds bounded prefixes', () => {
    const t = buildSearchTokens('Fix Login', 'ENG-12');
    expect(t).toContain('fi');
    expect(t).toContain('login');
    expect(t).toContain('eng');
    expect(t.length).toBeLessThanOrEqual(200);
  });
});

describe('shouldMoveTodoToBacklog', () => {
  const todo = { statusCategory: 'unstarted' as const, dueDate: null, archivedAt: null, deletedAt: null };
  it('moves a Todo task with no date or an overdue date', () => {
    expect(shouldMoveTodoToBacklog(todo, '2026-12-22')).toBe(true);
    expect(shouldMoveTodoToBacklog({ ...todo, dueDate: '2026-12-21' }, '2026-12-22')).toBe(true);
  });
  it('keeps a task due today or later, and tasks in other statuses', () => {
    expect(shouldMoveTodoToBacklog({ ...todo, dueDate: '2026-12-22' }, '2026-12-22')).toBe(false);
    expect(shouldMoveTodoToBacklog({ ...todo, dueDate: '2027-01-01' }, '2026-12-22')).toBe(false);
    expect(shouldMoveTodoToBacklog({ ...todo, statusCategory: 'started' }, '2026-12-22')).toBe(false);
    expect(shouldMoveTodoToBacklog({ ...todo, archivedAt: 1 }, '2026-12-22')).toBe(false);
    expect(shouldMoveTodoToBacklog({ ...todo, deletedAt: 1 }, '2026-12-22')).toBe(false);
  });
});

describe('status transitions', () => {
  it('sets and clears timestamps', () => {
    const base = { statusCategory: 'unstarted' as const, startedAt: null, completedAt: null, canceledAt: null };
    const s = statusTransitionPatch(base, 'started', 10);
    expect(s.startedAt).toBe(10);
    const c = statusTransitionPatch(s, 'completed', 20);
    expect(c.completedAt).toBe(20);
    expect(c.startedAt).toBe(10);
    const r = statusTransitionPatch(c, 'unstarted', 30);
    expect(r.completedAt).toBeNull();
  });

  it('sets dueDate to the transition date when moving to In Review without a dueDate', () => {
    const at = new Date(2026, 11, 17, 14, 30, 0).getTime();
    const base = { statusCategory: 'started' as const, startedAt: 10, completedAt: null, canceledAt: null, dueDate: null, startDate: null };
    const patch = statusTransitionPatch(base, 'started', at, { statusName: 'In Review' });
    expect(patch.dueDate).toBe('2026-12-17');
  });

  it('does not overwrite an existing dueDate when moving to In Review', () => {
    const at = new Date(2026, 11, 17, 14, 30, 0).getTime();
    const base = { statusCategory: 'started' as const, startedAt: 10, completedAt: null, canceledAt: null, dueDate: '2026-12-10', startDate: null };
    const patch = statusTransitionPatch(base, 'started', at, { statusName: 'In Review' });
    expect(patch.dueDate).toBeUndefined();
  });

  it('does not set dueDate for non-review statuses', () => {
    const at = new Date(2026, 11, 17, 14, 30, 0).getTime();
    const base = { statusCategory: 'unstarted' as const, startedAt: null, completedAt: null, canceledAt: null, dueDate: null, startDate: null };
    expect(statusTransitionPatch(base, 'started', at, { statusName: 'In Progress' }).dueDate).toBeUndefined();
    expect(statusTransitionPatch(base, 'completed', at, { statusName: 'Done' }).dueDate).toBeUndefined();
  });

  it('respects explicit isReview option for custom review status names', () => {
    const at = new Date(2026, 11, 17, 14, 30, 0).getTime();
    const base = { statusCategory: 'started' as const, startedAt: 10, completedAt: null, canceledAt: null, dueDate: null, startDate: null };
    const patch = statusTransitionPatch(base, 'started', at, { statusName: 'QA Sign-off', isReview: true });
    expect(patch.dueDate).toBe('2026-12-17');
  });

  it('clamps dueDate to startDate if startDate is in the future', () => {
    const at = new Date(2026, 11, 17, 14, 30, 0).getTime();
    const base = { statusCategory: 'started' as const, startedAt: 10, completedAt: null, canceledAt: null, dueDate: null, startDate: '2026-12-25' };
    const patch = statusTransitionPatch(base, 'started', at, { statusName: 'In Review' });
    expect(patch.dueDate).toBe('2026-12-25');
  });

  it('matches review status names case-insensitively', () => {
    expect(isReviewStatusName('In Review')).toBe(true);
    expect(isReviewStatusName('inreview')).toBe(true);
    expect(isReviewStatusName('Code Review')).toBe(true);
    expect(isReviewStatusName('In Progress')).toBe(false);
    expect(isReviewStatusName(null)).toBe(false);
    expect(toLocalDateOnly(new Date(2026, 0, 5, 9, 0, 0).getTime())).toBe('2026-01-05');
  });
});

describe('resolveBackfillReviewDate', () => {
  const isReview = (id: string) => id === 'st-review' || id === 'st-old-review';
  const baseIssue = {
    statusId: 'st-done',
    dueDate: null as string | null,
    startDate: null as string | null,
    createdAt: new Date(2026, 11, 10, 10, 0, 0).getTime(),
    startedAt: new Date(2026, 11, 11, 10, 0, 0).getTime(),
    updatedAt: new Date(2026, 11, 16, 10, 0, 0).getTime(),
    deletedAt: null as number | null,
  };

  it('picks the earliest statusId transition into In Review', () => {
    const first = new Date(2026, 11, 13, 12, 0, 0).getTime();
    const second = new Date(2026, 11, 15, 12, 0, 0).getTime();
    expect(resolveBackfillReviewDate({
      issue: baseIssue,
      activities: [
        { field: 'statusId', to: 'st-review', createdAt: second },
        { field: 'statusId', to: 'st-old-review', createdAt: first },
      ],
      isReviewStatusId: isReview,
    })).toBe('2026-12-13');
  });

  it('falls back to earliest agent run in review when activity has no review transition', () => {
    const runAt = new Date(2026, 11, 14, 15, 0, 0).getTime();
    expect(resolveBackfillReviewDate({
      issue: baseIssue,
      activities: [],
      runs: [{ status: 'failed', finishedAt: new Date(2026, 11, 12, 10, 0, 0).getTime() }, { status: 'review', finishedAt: runAt }],
      isReviewStatusId: isReview,
    })).toBe('2026-12-14');
  });

  it('falls back to issue updatedAt if currently in In Review without history', () => {
    expect(resolveBackfillReviewDate({
      issue: { ...baseIssue, statusId: 'st-review' },
      activities: [],
      isReviewStatusId: isReview,
    })).toBe('2026-12-16');
  });

  it('returns null when dueDate is already set, deleted, or never moved to In Review', () => {
    expect(resolveBackfillReviewDate({
      issue: { ...baseIssue, dueDate: '2026-12-01' },
      activities: [{ field: 'statusId', to: 'st-review', createdAt: new Date(2026, 11, 13, 12, 0, 0).getTime() }],
      isReviewStatusId: isReview,
    })).toBeNull();
    expect(resolveBackfillReviewDate({
      issue: { ...baseIssue, deletedAt: 123 },
      activities: [{ field: 'statusId', to: 'st-review', createdAt: new Date(2026, 11, 13, 12, 0, 0).getTime() }],
      isReviewStatusId: isReview,
    })).toBeNull();
    expect(resolveBackfillReviewDate({
      issue: baseIssue,
      activities: [{ field: 'statusId', to: 'st-done', createdAt: new Date(2026, 11, 13, 12, 0, 0).getTime() }],
      isReviewStatusId: isReview,
    })).toBeNull();
  });

  it('clamps backfilled dueDate to startDate if startDate is later', () => {
    expect(resolveBackfillReviewDate({
      issue: { ...baseIssue, startDate: '2026-12-20' },
      activities: [{ field: 'statusId', to: 'st-review', createdAt: new Date(2026, 11, 13, 12, 0, 0).getTime() }],
      isReviewStatusId: isReview,
    })).toBe('2026-12-20');
  });
});

describe('relations', () => {
  it('detects cycles', () => {
    const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
    expect(wouldCreateCycle(edges, 'c', 'a')).toBe(true);
    expect(wouldCreateCycle(edges, 'a', 'c')).toBe(false);
    expect(wouldCreateCycle(edges, 'a', 'a')).toBe(true);
  });
});

describe('recurrence', () => {
  it('computes next date', () => {
    expect(nextRecurrence('FREQ=WEEKLY;INTERVAL=2', '2026-01-01')).toBe('2026-01-15');
    expect(nextRecurrence('FREQ=BAD', '2026-01-01')).toBeNull();
  });
});

describe('roles', () => {
  it('enforces hierarchy', () => {
    expect(can('viewer', 'issues.create')).toBe(false);
    expect(can('guest', 'issues.create')).toBe(true);
    expect(can('member', 'members.invite')).toBe(false);
    expect(can('admin', 'members.invite')).toBe(true);
    expect(can('admin', 'workspace.delete')).toBe(false);
    expect(canAssignRole('admin', 'member', 'admin')).toBe(false);
    expect(canAssignRole('owner', 'member', 'admin')).toBe(true);
    expect(canAssignRole('admin', 'member', 'guest')).toBe(true);
    expect(canAssignRole('member', 'guest', 'viewer')).toBe(false);
  });
  it('custom roles cannot grant owner-only permissions', () => {
    const p = resolvePermissions('member', {
      id: 'x', name: 'x', baseRole: 'member', grant: ['workspace.delete', 'audit.read'], revoke: ['issues.update'],
    });
    expect(p.has('workspace.delete')).toBe(false);
    expect(p.has('audit.read')).toBe(true);
    expect(p.has('issues.update')).toBe(false);
  });
  it('clamps an owner-based custom role to admin and honors revocations', () => {
    const p = resolvePermissions('owner', {
      id: 'x', name: 'x', baseRole: 'owner', grant: ['workspace.billing'], revoke: ['audit.read'],
    });
    expect(p.has('members.manage')).toBe(true);
    expect(p.has('workspace.delete')).toBe(false);
    expect(p.has('workspace.billing')).toBe(false);
    expect(p.has('audit.read')).toBe(false);
  });
});

describe('updateIssueInput', () => {
  it('does not inject defaults into partial updates', () => {
    expect(updateIssueInput.parse({ title: 'x' })).toEqual({ title: 'x' });
  });
  it('rejects unknown fields', () => {
    expect(() => updateIssueInput.parse({ teamId: 'other' })).toThrow();
  });
});

describe('memberCanSeeTeam', () => {
  it('admins see all, members see public + own, guests only own, deactivated nothing', () => {
    expect(memberCanSeeTeam({ role: 'admin' }, 'sec', true)).toBe(true);
    expect(memberCanSeeTeam({ role: 'member', teamIds: [] }, 'eng', false)).toBe(true);
    expect(memberCanSeeTeam({ role: 'member', teamIds: [] }, 'sec', true)).toBe(false);
    expect(memberCanSeeTeam({ role: 'member', teamIds: ['sec'] }, 'sec', true)).toBe(true);
    expect(memberCanSeeTeam({ role: 'guest', teamIds: [] }, 'eng', false)).toBe(false);
    expect(memberCanSeeTeam({ role: 'viewer', teamIds: ['eng'] }, 'eng', false)).toBe(true);
    expect(memberCanSeeTeam({ role: 'owner', deactivated: true }, 'eng', false)).toBe(false);
  });
});
