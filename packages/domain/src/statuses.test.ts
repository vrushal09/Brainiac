import { describe, expect, it } from 'vitest';
import { workspaceStatuses } from './statuses.js';

describe('workspaceStatuses', () => {
  it('lists each status once across projects, in workflow order', () => {
    const list = workspaceStatuses([
      { id: 'b2', category: 'started', name: 'In Progress', position: 2 },
      { id: 'a1', category: 'unstarted', name: 'Todo', position: 1 },
      { id: 'b1', category: 'unstarted', name: 'todo ', position: 1 },
    ]);
    expect(list.map((s) => s.id)).toEqual(['a1', 'b2']);
  });
});
