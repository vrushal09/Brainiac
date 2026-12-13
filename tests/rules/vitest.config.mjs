// The rules and team-sync tests. Server modules open the database when imported, so the throwaway one is set here,
// before any test file loads, and never the real data folder.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export default {
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    env: { YG_DB_FILE: ':memory:', YG_DATA_DIR: mkdtempSync(join(tmpdir(), 'vbot-rules-')) },
    fileParallelism: false,
    testTimeout: 60_000,
  },
};
