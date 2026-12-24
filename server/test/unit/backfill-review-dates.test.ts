import { afterEach, describe, expect, it } from 'vitest';
import { LocalDatabase } from '@brainiac/localdb/admin';
import { Engine } from '@brainiac/localdb/engine';
import { backfillReviewDatesOnDb } from '../../src/scripts/backfill-review-dates.js';

describe('backfillReviewDatesOnDb', () => {
  const engines: Engine[] = [];
  const makeDb = () => {
    const engine = new Engine(':memory:');
    engines.push(engine);
    return new LocalDatabase(engine);
  };
  afterEach(() => {
    while (engines.length) engines.pop()!.close();
  });

  it('backfills undated issues across workspaces and handles transferred activity, runs, dry-run, and idempotency', async () => {
    const db = makeDb();

    await db.doc('workspaces/ws1').set({ id: 'ws1', name: 'Workspace One' });
    await db.doc('workspaces/ws2').set({ id: 'ws2', name: 'Workspace Two' });

    await db.doc('workspaces/ws1/statuses/ws1-prog').set({ id: 'ws1-prog', teamId: 't1', name: 'In Progress', category: 'started' });
    await db.doc('workspaces/ws1/statuses/ws1-rev').set({ id: 'ws1-rev', teamId: 't1', name: 'In Review', category: 'started' });
    await db.doc('workspaces/ws1/statuses/ws1-done').set({ id: 'ws1-done', teamId: 't1', name: 'Done', category: 'completed' });

    await db.doc('workspaces/ws2/statuses/ws2-rev').set({ id: 'ws2-rev', teamId: 't2', name: 'In Review', category: 'started' });
    await db.doc('workspaces/ws2/statuses/ws2-done').set({ id: 'ws2-done', teamId: 't2', name: 'Done', category: 'completed' });

    const dec13 = new Date(2026, 11, 13, 12, 0, 0).getTime();
    const dec14 = new Date(2026, 11, 14, 12, 0, 0).getTime();
    const dec15 = new Date(2026, 11, 15, 12, 0, 0).getTime();
    const dec16 = new Date(2026, 11, 16, 12, 0, 0).getTime();

    // 1. Undated Done issue with two review transitions -> picks earliest (2026-12-13)
    await db.doc('workspaces/ws1/issues/i1').set({
      id: 'i1', identifier: 'PRJ-1', statusId: 'ws1-done', dueDate: null, startDate: null,
      createdAt: dec13, startedAt: dec13, updatedAt: dec15, deletedAt: null,
    });
    await db.doc('workspaces/ws1/issues/i1/activity/a1').set({ id: 'a1', field: 'statusId', to: 'ws1-rev', createdAt: dec15 });
    await db.doc('workspaces/ws1/issues/i1/activity/a2').set({ id: 'a2', field: 'statusId', to: 'ws1-rev', createdAt: dec13 });

    // 2. Already dated issue -> untouched
    await db.doc('workspaces/ws1/issues/i2').set({
      id: 'i2', identifier: 'PRJ-2', statusId: 'ws1-done', dueDate: '2026-12-01', startDate: null,
      createdAt: dec13, startedAt: dec13, updatedAt: dec15, deletedAt: null,
    });
    await db.doc('workspaces/ws1/issues/i2/activity/a1').set({ id: 'a1', field: 'statusId', to: 'ws1-rev', createdAt: dec14 });

    // 3. Undated issue with no review activity, but an agentRun in review -> 2026-12-14
    await db.doc('workspaces/ws1/issues/i3').set({
      id: 'i3', identifier: 'PRJ-3', statusId: 'ws1-prog', dueDate: null, startDate: null,
      createdAt: dec13, startedAt: dec13, updatedAt: dec15, deletedAt: null,
    });
    await db.doc('workspaces/ws1/agentRuns/r1').set({ id: 'r1', issueId: 'i3', status: 'review', finishedAt: dec14, updatedAt: dec14 });

    // 4. Undated issue never moved to review -> untouched
    await db.doc('workspaces/ws1/issues/i4').set({
      id: 'i4', identifier: 'PRJ-4', statusId: 'ws1-prog', dueDate: null, startDate: null,
      createdAt: dec13, startedAt: dec13, updatedAt: dec15, deletedAt: null,
    });

    // 5. Transferred issue in ws2 whose activity still references ws1's In Review statusId -> 2026-12-13
    await db.doc('workspaces/ws2/issues/i5').set({
      id: 'i5', identifier: 'BRAINA-5', statusId: 'ws2-done', dueDate: null, startDate: null,
      createdAt: dec13, startedAt: dec13, updatedAt: dec15, deletedAt: null,
    });
    await db.doc('workspaces/ws2/issues/i5/activity/a1').set({ id: 'a1', field: 'statusId', to: 'ws1-rev', createdAt: dec13 });

    // 6. Currently in In Review with no activity -> falls back to updatedAt (2026-12-16)
    await db.doc('workspaces/ws2/issues/i6').set({
      id: 'i6', identifier: 'BRAINA-6', statusId: 'ws2-rev', dueDate: null, startDate: null,
      createdAt: dec13, startedAt: dec13, updatedAt: dec16, deletedAt: null,
    });

    // Dry run reports all 4 without writing
    const dry = await backfillReviewDatesOnDb(db, { dryRun: true, now: dec16 });
    expect(dry.workspaces).toBe(2);
    expect(dry.scanned).toBe(6);
    expect(dry.updated.map((u) => [u.identifier, u.dueDate])).toEqual([
      ['PRJ-1', '2026-12-13'],
      ['PRJ-3', '2026-12-14'],
      ['BRAINA-5', '2026-12-13'],
      ['BRAINA-6', '2026-12-16'],
    ]);
    expect((await db.doc('workspaces/ws1/issues/i1').get()).get('dueDate')).toBeNull();

    // Real run applies the updates
    const real = await backfillReviewDatesOnDb(db, { now: dec16 });
    expect(real.updated).toHaveLength(4);
    expect((await db.doc('workspaces/ws1/issues/i1').get()).get('dueDate')).toBe('2026-12-13');
    expect((await db.doc('workspaces/ws1/issues/i2').get()).get('dueDate')).toBe('2026-12-01');
    expect((await db.doc('workspaces/ws1/issues/i3').get()).get('dueDate')).toBe('2026-12-14');
    expect((await db.doc('workspaces/ws1/issues/i4').get()).get('dueDate')).toBeNull();
    expect((await db.doc('workspaces/ws2/issues/i5').get()).get('dueDate')).toBe('2026-12-13');
    expect((await db.doc('workspaces/ws2/issues/i6').get()).get('dueDate')).toBe('2026-12-16');

    // Second run is a no-op
    const again = await backfillReviewDatesOnDb(db, { now: dec16 });
    expect(again.updated).toHaveLength(0);
  });
});
