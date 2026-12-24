/** Carries settings saved in this browser under the old key names over to the new ones. Imported before the app. */
import { LEGACY } from '@brainiac/domain';

for (const key of Object.keys(localStorage)) {
  if (!key.startsWith(LEGACY.storagePrefix)) continue;
  const next = `brainiac.${key.slice(LEGACY.storagePrefix.length)}`;
  if (localStorage.getItem(next) === null) localStorage.setItem(next, localStorage.getItem(key)!);
  localStorage.removeItem(key);
}
