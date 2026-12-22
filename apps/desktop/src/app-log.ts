/** A short history of why the app closed, kept in the app's data folder. No task text or tokens go in it. */
import { appendFileSync, statSync, writeFileSync } from 'node:fs';

const MAX_BYTES = 256 * 1024;

export function createAppLog(file: string) {
  return (message: string) => {
    try {
      try { if (statSync(file).size > MAX_BYTES) writeFileSync(file, ''); } catch { /* not written yet */ }
      appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${message}\n`);
    } catch { /* logging must never stop the app */ }
  };
}
