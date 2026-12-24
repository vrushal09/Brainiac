import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupDatabase } from './backup.js';
import { Engine } from './engine.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'brainiac-backup-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const day = (n: number) => new Date(2026, 0, n, 12);

describe('backupDatabase', () => {
  it('copies data that is still open in the app, once a day', () => {
    const file = join(dir, 'brainiac.db');
    const engine = new Engine(file);
    engine.commit([{ type: 'set', path: 'workspaces/a', data: { logoUrl: 'data:image/png;base64,AA' } }]);
    const copy = backupDatabase(file, day(1))!;
    expect(backupDatabase(file, day(1))).toBeNull();
    engine.close();

    const restored = new Engine(copy);
    expect(restored.get('workspaces/a')?.data.logoUrl).toBe('data:image/png;base64,AA');
    restored.close();
  });

  it('keeps uploaded files, even ones deleted later', () => {
    const file = join(dir, 'brainiac.db');
    new Engine(file).close();
    mkdirSync(join(dir, 'files'));
    writeFileSync(join(dir, 'files', 'logo.png'), 'x');
    backupDatabase(file, day(1));
    rmSync(join(dir, 'files', 'logo.png'));
    backupDatabase(file, day(2));
    expect(existsSync(join(dir, 'backups', 'files', 'logo.png'))).toBe(true);
  });

  it('keeps only the newest copies', () => {
    const file = join(dir, 'brainiac.db');
    new Engine(file).close();
    for (const n of [1, 2, 3]) backupDatabase(file, day(n), 2);
    expect(readdirSync(join(dir, 'backups')).filter((n) => n.endsWith('.db'))).toEqual(['brainiac-2026-01-02.db', 'brainiac-2026-01-03.db']);
  });

  it('leaves older copies alone when the database is damaged', () => {
    const file = join(dir, 'brainiac.db');
    new Engine(file).close();
    backupDatabase(file, day(1), 1);
    writeFileSync(file, 'not a database');
    expect(() => backupDatabase(file, day(2), 1)).toThrow();
    expect(readdirSync(join(dir, 'backups'))).toContain('brainiac-2026-01-01.db');
  });
});
