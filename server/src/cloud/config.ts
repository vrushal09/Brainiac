/**
 * The cloud services, off unless chosen. A Cloud host names its own Firebase project (first-run screen, or `.demo.env`
 * or `.env` in the checkout or the data folder, which can also add ImageKit). The built-in project is only for PCs that
 * already used it. Placeholders count as not set.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { modeFileSchema, type ModeFile } from '@brainiac/domain';
import { dataDir } from '@brainiac/localdb/admin';

export interface CloudConfig {
  firebase: {
    web: { apiKey: string; authDomain: string; projectId: string; appId: string };
  } | null;
  imagekit: { publicKey: string; privateKey: string; urlEndpoint: string } | null;
}

/** Brainiac's own Firebase project. These identify it to Google; they are not secrets (the rules are what protect data). */
const BUILT_IN = {
  web: {
    apiKey: 'AIzaSyCVHYZQiGSwC5LepSrNa50HKhV6TBWMaOM',
    authDomain: 'lockify-72a3a.firebaseapp.com',
    projectId: 'lockify-72a3a',
    appId: '1:998917943156:web:f7797e5ac163c0084f0621',
  },
};

/** The project built in before. A PC that chose it on the first screen follows the built-in one. */
const RETIRED_PROJECT = 'datacomb-test-01';

/** The project Brainiac moved to. A PC signs in again there and waits for its data before syncing. */
export const MOVED_TO = 'lockify-72a3a';

const set = (v: string | undefined) => (v && !/replace[_-]?me|your[_-]/i.test(v) ? v.trim() : undefined);

export function parseCloudConfig(env: Record<string, string | undefined>): CloudConfig {
  let firebase: CloudConfig['firebase'] = null;
  const [apiKey, authDomain, projectId, appId] = ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_PROJECT_ID', 'FIREBASE_APP_ID'].map((k) => set(env[k]));
  if (apiKey && authDomain && projectId && appId) firebase = { web: { apiKey, authDomain, projectId, appId } };
  const [publicKey, privateKey, urlEndpoint] = ['IMAGEKIT_PUBLIC_KEY', 'IMAGEKIT_PRIVATE_KEY', 'IMAGEKIT_URL_ENDPOINT'].map((k) => set(env[k]));
  const imagekit = publicKey && privateKey && urlEndpoint ? { publicKey, privateKey, urlEndpoint: urlEndpoint.replace(/\/*$/, '/') } : null;
  return { firebase, imagekit };
}

let loaded: CloudConfig | null = null;

/** Settings from the environment or an env file. */
function envConfig(): CloudConfig {
  const roots: string[] = [dataDir()];
  // The checkout: the nearest folder above the working directory that has an env file.
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    roots.push(dir);
    if (dirname(dir) === dir) break;
  }
  let env: Record<string, string | undefined> = process.env;
  for (const root of roots) {
    const file = ['.env', '.demo.env'].map((n) => join(root, n)).find((f) => existsSync(f));
    if (!file) continue;
    const found = parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
    if (!Object.keys(found).some((k) => /^(FIREBASE|IMAGEKIT)_/.test(k))) continue;
    env = { ...found, ...process.env };
    break;
  }
  return parseCloudConfig(env);
}

/** What was chosen on the first-run screen. */
function chosen(): ModeFile | null {
  try {
    return modeFileSchema.parse(JSON.parse(readFileSync(join(dataDir(), 'mode.json'), 'utf8')));
  } catch {
    return null;
  }
}

/** Whether this PC already names a Firebase project by hand. */
export const cloudFromEnv = () => !!envConfig().firebase;

/**
 * Nothing chosen and no cloud used on this PC. The desktop app then asks first, and until it has an answer the cloud
 * stays off, so no team database is made that would look like an earlier use.
 */
export function needsChoice(): boolean {
  if (cloudFromEnv()) return false;
  const choice = chosen();
  return choice ? choice.mode === 'ask' : !['team.db', 'team-session.json'].some((name) => existsSync(join(dataDir(), name)));
}

/** An env file wins, then the first-run choice, then the built-in project. */
export function resolveCloudConfig(env: CloudConfig, choice: ModeFile | null, asking = false): CloudConfig {
  if (env.firebase) return env;
  if (asking) return { firebase: null, imagekit: env.imagekit };
  if (choice?.mode === 'local') return { firebase: null, imagekit: env.imagekit };
  if (!choice || choice.mode === 'ask' || choice.firebase.projectId === RETIRED_PROJECT) return { ...env, firebase: BUILT_IN };
  const keys = choice.imagekit;
  return {
    firebase: { web: choice.firebase },
    imagekit: env.imagekit ?? (keys ? { ...keys, urlEndpoint: keys.urlEndpoint.replace(/\/*$/, '/') } : null),
  };
}

export function cloudConfig(): CloudConfig {
  if (loaded) return loaded;
  // Tests never touch real cloud projects.
  if (process.env.VITEST) return (loaded = { firebase: null, imagekit: null });
  // With nothing chosen and no earlier cloud use, the cloud stays off, in the desktop app and in a run from source.
  return (loaded = resolveCloudConfig(envConfig(), chosen(), needsChoice()));
}
