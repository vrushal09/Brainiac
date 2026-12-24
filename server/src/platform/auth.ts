/**
 * Who is using the app. Brainiac runs for one person on one PC: the owner, identified by a secret kept in the data
 * folder that the app's own page reads from this server. Other records exist so tests can act as several people.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { dataDir, getDatabase } from '@brainiac/localdb/admin';

export interface UserRecord {
  uid: string;
  email?: string;
  displayName?: string;
  photoURL?: string;
  emailVerified: boolean;
  disabled: boolean;
}

export const OWNER_UID = 'local-owner';

/** A random value created once and kept in the data folder. */
export function localSecret(name: string): string {
  const file = join(dataDir(), name);
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    const value = randomBytes(32).toString('base64');
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(file, value, { mode: 0o600, flag: 'wx' });
    return value;
  }
}

const users = () => getDatabase().collection('_server/localAuth/users');
const tokens = () => getDatabase().collection('_server/localAuth/tokens');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export function owner(): UserRecord {
  let name = process.env.BRAINIAC_USER_NAME;
  try { name ??= userInfo().username; } catch { /* no account name on this system */ }
  return { uid: OWNER_UID, email: process.env.BRAINIAC_USER_EMAIL ?? 'owner@brainiac.local', displayName: name ?? 'Owner', emailVerified: true, disabled: false };
}

/** In a team, a run, automation or workflow someone else made belongs to their PC; alone, everything is this PC's. */
export const isOthers = (maker: unknown) => {
  const me = getDatabase().engine.meta('user');
  return !!me && typeof maker === 'string' && maker !== me;
};

export const ownerToken = () => localSecret('session-token');

export const auth = {
  async getUser(uid: string): Promise<UserRecord> {
    const stored = (await users().doc(uid).get()).data() as UserRecord | undefined;
    if (stored) return stored;
    if (uid === OWNER_UID) return owner();
    throw new Error('No such user');
  },
  async createUser(input: { uid?: string; email?: string; displayName?: string; emailVerified?: boolean; password?: string }): Promise<UserRecord> {
    const { password: _, ...profile } = input; // there are no passwords locally
    const user: UserRecord = { emailVerified: false, disabled: false, ...profile, uid: input.uid ?? randomUUID().replaceAll('-', '') };
    await users().doc(user.uid).create({ ...user });
    return user;
  },
  async updateUser(uid: string, patch: Partial<Omit<UserRecord, 'uid'>>) {
    await users().doc(uid).set({ ...(await this.getUser(uid)), ...patch });
    return this.getUser(uid);
  },
  async revokeToken(token: string) { await tokens().doc(hash(token)).delete(); },
  /** A session token for a stored user. */
  async createToken(uid: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await tokens().doc(hash(token)).set({ uid });
    return token;
  },
  async verifyIdToken(token: string, checkRevoked = false) {
    const uid = token === ownerToken() ? OWNER_UID : (await tokens().doc(hash(token)).get()).get('uid') as string | undefined;
    if (!uid) throw new Error('Invalid session');
    const user = await this.getUser(uid);
    if (checkRevoked && user.disabled) throw new Error('This account is disabled');
    return { uid, email: user.email, email_verified: user.emailVerified };
  },
};
