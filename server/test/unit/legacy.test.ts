import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { aliasOldEnv } from '@brainiac/domain';
import { backupDatabase } from '@brainiac/localdb/backup';
import { databaseFile, dataDir } from '@brainiac/localdb/admin';
import { isOAuthAccessToken } from '../../src/oauth/server.js';

const root = mkdtempSync(join(tmpdir(), 'brainiac-legacy-'));
const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; rmSync(root, { recursive: true, force: true }); });

describe('an install made before the rename', () => {
  it('keeps its data folder and database; a new install gets the new names', () => {
    delete process.env.BRAINIAC_DATA_DIR;
    delete process.env.YG_DATA_DIR;
    process.env.LOCALAPPDATA = root;
    expect(dataDir()).toBe(join(root, 'Brainiac'));
    mkdirSync(join(root, 'YG'), { recursive: true });
    writeFileSync(join(root, 'YG', 'yg.db'), '');
    expect(dataDir()).toBe(join(root, 'YG'));
    expect(databaseFile()).toBe(join(root, 'YG', 'yg.db'));
  });
  it('rotates old and new backups by date, not by name', () => {
    const backups = join(root, 'data', 'backups');
    mkdirSync(backups, { recursive: true });
    for (const n of ['yg-2026-01-02.db', 'yg-2026-01-03.db']) writeFileSync(join(backups, n), '');
    const file = join(root, 'data', 'x.db');
    writeFileSync(file, '');
    const made = backupDatabase(file, new Date(2026, 0, 4), 2);
    expect(made).toContain('brainiac-2026-01-04.db');
    expect(backupDatabase(file, new Date(2026, 0, 4), 2)).toBeNull();
  });
  it('still accepts its settings and tokens', () => {
    const env: Record<string, string | undefined> = { YG_PORT: '5', BRAINIAC_USER_NAME: 'new', YG_USER_NAME: 'old' };
    aliasOldEnv(env);
    expect([env.BRAINIAC_PORT, env.BRAINIAC_USER_NAME]).toEqual(['5', 'new']);
    expect(isOAuthAccessToken('Bearer ygo_a.b')).toBe(true);
    expect(isOAuthAccessToken('Bearer bro_a.b')).toBe(true);
  });
});
