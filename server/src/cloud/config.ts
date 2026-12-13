/**
 * The cloud services. The Firebase web settings are built in; `.demo.env` or `.env` in the checkout, or `.env` in the
 * data folder, can name another project or add ImageKit. Placeholders count as not set.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { dataDir } from '@yg/localdb/admin';

export interface CloudConfig {
  firebase: {
    web: { apiKey: string; authDomain: string; projectId: string; appId: string };
  } | null;
  imagekit: { publicKey: string; privateKey: string; urlEndpoint: string } | null;
}

/** Brainiac's own Firebase project. These identify it to Google; they are not secrets (the rules are what protect data). */
const BUILT_IN = {
  web: {
    apiKey: 'AIzaSyBEGXZTmhZBr-Y4KH05MkkY2KGCZWvPZqQ',
    authDomain: 'datacomb-test-01.firebaseapp.com',
    projectId: 'datacomb-test-01',
    appId: '1:72480026728:web:5fba0c85b58722134a0bdd',
  },
};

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
  let env: Record<string, string | undefined> = process.env;
  for (const root of roots) {
    const file = ['.env', '.demo.env'].map((n) => join(root, n)).find((f) => existsSync(f));
    if (!file) continue;
    const found = parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
    if (!Object.keys(found).some((k) => /^(FIREBASE|IMAGEKIT)_/.test(k))) continue;
    env = { ...found, ...process.env };
    break;
  }
  const config = parseCloudConfig(env);
  return (loaded = { ...config, firebase: config.firebase ?? BUILT_IN });
}
