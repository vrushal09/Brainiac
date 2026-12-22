import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createAppLog } from './app-log.js';

test('keeps a line per event and starts over when the file grows large', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-log-'));
  const file = join(dir, 'app.log');
  const log = createAppLog(file);
  log('started');
  log('before-quit');
  expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(2);
  writeFileSync(file, 'x'.repeat(300 * 1024));
  log('again');
  expect(readFileSync(file, 'utf8')).toMatch(/^\S+ \[\d+\] again\n$/);
  rmSync(dir, { recursive: true, force: true });
});
