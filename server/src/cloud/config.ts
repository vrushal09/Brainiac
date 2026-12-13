/**
 * The optional cloud services, read from env files: `.demo.env` or `.env` in the checkout, or `.env` in the data
 * folder (the installed app). Without them vBot keeps everything on this PC. Placeholders count as not set.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { dataDir } from '@yg/localdb/admin';

export interface CloudConfig {
  firebase: {
    web: { apiKey: string; authDomain: string; projectId: string; appId: string };
    /** Null in team mode, where each person's own sign-in is used instead. */
    serviceAccount: { project_id: string; client_email: string; private_key: string } | null;
    /** When set, only this Google account may sign in. */
    allowedEmail: string | null;
  } | null;
  imagekit: { publicKey: string; privateKey: string; urlEndpoint: string } | null;
}

const set = (v: string | undefined) => (v && !/replace[_-]?me|your[_-]/i.test(v) ? v.trim() : undefined);

export function parseCloudConfig(env: Record<string, string | undefined>, baseDir: string, warn: (m: string) => void = console.warn): CloudConfig {
  let firebase: CloudConfig['firebase'] = null;
  const [apiKey, authDomain, projectId, appId, account] = ['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_PROJECT_ID', 'FIREBASE_APP_ID', 'FIREBASE_SERVICE_ACCOUNT'].map((k) => set(env[k]));
  const team = set(env.VBOT_TEAM_MODE) === 'true';
  if (team && apiKey && authDomain && projectId && appId) {
    firebase = { web: { apiKey, authDomain, projectId, appId }, serviceAccount: null, allowedEmail: null };
  } else if (apiKey && authDomain && projectId && appId) {
    const file = account && (isAbsolute(account) ? account : resolve(baseDir, account));
    if (!file || !existsSync(file)) warn('Firebase is off: FIREBASE_SERVICE_ACCOUNT does not point to a service account key file. Data stays on this PC.');
    else {
      const serviceAccount = JSON.parse(readFileSync(file, 'utf8')) as NonNullable<NonNullable<CloudConfig['firebase']>['serviceAccount']>;
      if (serviceAccount.project_id !== projectId) throw new Error(`The service account key is for “${serviceAccount.project_id}”, not FIREBASE_PROJECT_ID “${projectId}”`);
      firebase = { web: { apiKey, authDomain, projectId, appId }, serviceAccount, allowedEmail: set(env.VBOT_ALLOWED_EMAIL)?.toLowerCase() ?? null };
    }
  }
  const [publicKey, privateKey, urlEndpoint] = ['IMAGEKIT_PUBLIC_KEY', 'IMAGEKIT_PRIVATE_KEY', 'IMAGEKIT_URL_ENDPOINT'].map((k) => set(env[k]));
  const imagekit = publicKey && privateKey && urlEndpoint ? { publicKey, privateKey, urlEndpoint: urlEndpoint.replace(/\/*$/, '/') } : null;
  return { firebase, imagekit };
}

let loaded: CloudConfig | null = null;

export function cloudConfig(): CloudConfig {
  if (loaded) return loaded;
  // Tests never touch real cloud projects.
  if (process.env.VITEST) return (loaded = { firebase: null, imagekit: null });
  const roots: string[] = [dataDir()];
  // The checkout: the nearest folder above the working directory that has an env file.
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    roots.push(dir);
    if (dirname(dir) === dir) break;
  }
  for (const root of roots) {
    const file = ['.env', '.demo.env'].map((n) => join(root, n)).find((f) => existsSync(f));
    if (!file) continue;
    const env = parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
    if (!Object.keys(env).some((k) => /^(FIREBASE|IMAGEKIT)_/.test(k))) continue;
    return (loaded = parseCloudConfig({ ...env, ...process.env }, root));
  }
  return (loaded = parseCloudConfig(process.env, process.cwd()));
}
