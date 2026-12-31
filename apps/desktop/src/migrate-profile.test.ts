import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { migrateProfile } from './migrate-profile.js';

test('imports preferences once without sharing device credentials or changing the old profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'brainiac-profile-'));
  try {
    const current = join(root, 'Brainiac');
    mkdirSync(current);
    const settings = join(current, 'settings.json');
    const agent = JSON.stringify({ folders: { repo: 'path' }, workspaces: { other: { token: 'test' } } });
    writeFileSync(join(root, 'settings.json'), '{"provider":"codex"}');
    writeFileSync(join(root, 'agent.json'), agent);
    migrateProfile(root, current);
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ provider: 'codex' });
    expect(JSON.parse(readFileSync(join(current, 'agent.json'), 'utf8'))).toEqual({ folders: { repo: 'path' }, workspaces: {} });
    expect(readFileSync(join(root, 'agent.json'), 'utf8')).toBe(agent);
    writeFileSync(settings, '{}');
    migrateProfile(root, current);
    expect(readFileSync(settings, 'utf8')).toBe('{}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
