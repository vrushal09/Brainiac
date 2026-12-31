import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function migrateProfile(legacy: string, current: string) {
  const marker = join(current, '.profile-imported');
  if (existsSync(marker)) return;
  for (const name of ['settings.json', 'agent.json']) {
    const source = join(legacy, name);
    const target = join(current, name);
    if (existsSync(target) || !existsSync(source)) continue;
    const saved = JSON.parse(readFileSync(source, 'utf8'));
    // The shared profile may also contain TARKON device tokens.
    const data = name === 'agent.json' ? { folders: saved.folders ?? {}, workspaces: {} } : saved;
    writeFileSync(target, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  }
  writeFileSync(marker, '');
}
