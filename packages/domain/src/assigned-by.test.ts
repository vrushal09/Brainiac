import { describe, expect, it } from 'vitest';
import { assignedBy } from './assigned-by.js';

const change = (actorId: string, from: string[], to: string[], createdAt: number) => ({ actorId, field: 'assigneeIds', from, to, createdAt });

describe('assignedBy', () => {
  it('is the creator when the history never adds the person', () => {
    expect(assignedBy([change('bob', ['me'], ['me', 'ann'], 1)], 'me', 'ann')).toBe('ann');
  });
  it('is whoever added them last', () => {
    expect(assignedBy([change('me', [], ['me'], 3), change('bob', [], ['me'], 1)], 'me', 'ann')).toBe('me');
    expect(assignedBy([change('bob', [], ['me'], 2)], 'me', 'me')).toBe('bob');
  });
});
