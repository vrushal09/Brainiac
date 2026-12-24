import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Every test file gets its own in-memory database; files and secrets go to a throwaway folder.
export default defineConfig({
  test: {
    env: { BRAINIAC_DB_FILE: ':memory:', BRAINIAC_DATA_DIR: mkdtempSync(join(tmpdir(), 'brainiac-test-')), BRAINIAC_TEST: '1' },
    setupFiles: ['test/setup.ts'],
  },
});
