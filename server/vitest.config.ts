import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Every test file gets its own in-memory database; files and secrets go to a throwaway folder.
export default defineConfig({
  test: {
    env: { YG_DB_FILE: ':memory:', YG_DATA_DIR: mkdtempSync(join(tmpdir(), 'yg-test-')), YG_TEST: '1' },
    setupFiles: ['test/setup.ts'],
  },
});
