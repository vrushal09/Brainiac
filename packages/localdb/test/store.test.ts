import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Engine, FieldValue, LocalDatabase, Timestamp } from '../src/admin.js';

const dir = mkdtempSync(join(tmpdir(), 'brainiac-db-'));
const file = join(dir, 'brainiac.db');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('local database', () => {
  it('keeps documents across restarts, with timestamps', async () => {
    const first = new LocalDatabase(new Engine(file));
    await first.doc('a/1').set({ n: 1, at: new Date(5000), tags: ['x'] });
    await first.doc('a/1').update({ n: FieldValue.increment(2), tags: FieldValue.arrayUnion('y') });
    first.engine.close();
    const again = new LocalDatabase(new Engine(file));
    const snap = await again.doc('a/1').get();
    expect(snap.data()).toEqual({ n: 3, at: Timestamp.fromMillis(5000), tags: ['x', 'y'] });
    again.engine.close();
  });

  it('writes a batch completely or not at all', async () => {
    const db = new LocalDatabase(new Engine(':memory:'));
    await db.doc('a/taken').set({});
    await expect(db.batch().set(db.doc('a/new'), {}).create(db.doc('a/taken'), {}).commit()).rejects.toMatchObject({ code: 6 });
    expect((await db.doc('a/new').get()).exists).toBe(false);
  });

  it('retries transactions that raced, so no increment is lost', async () => {
    const db = new LocalDatabase(new Engine(':memory:'));
    const ref = db.doc('c/counter');
    await Promise.all(Array.from({ length: 20 }, () => db.runTransaction(async (tx) => {
      const n = ((await tx.get(ref)).get('n') as number | undefined) ?? 0;
      tx.set(ref, { n: n + 1 });
    })));
    expect((await ref.get()).get('n')).toBe(20);
  });
});
