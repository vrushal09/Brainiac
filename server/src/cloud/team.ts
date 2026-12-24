/** Team mode: who is signed in on this PC, their tokens, and the sync that runs for them. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, type LocalDatabase } from '@brainiac/localdb/admin';
import { auth } from '../platform/auth.js';
import { setTransferCloud } from '../services/transfers.js';
import { backupTeamFiles, setTeamFiles, shareFiles } from '../platform/storage.js';
import type { CloudConfig } from './config.js';
import { firestoreFiles } from './firestore-files.js';
import { firestoreRest } from './rest.js';
import { SignInError } from './browser-signin.js';
import { moveLocalData } from './migrate.js';
import { sendInviteEmail, teamInvites, type Me } from './team-invites.js';
import { MOVED_TO } from './config.js';
import { createTeamSync } from './team-sync.js';

type Firebase = NonNullable<CloudConfig['firebase']>;
interface Kept { uid: string; refreshToken: string; project?: string }

const file = () => join(dataDir(), 'team-session.json');
const kept = (): Kept | null => {
  try { return JSON.parse(readFileSync(file(), 'utf8')) as Kept; } catch { return null; }
};
const keep = (value: Kept) => {
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(file(), JSON.stringify(value), { mode: 0o600 });
};

export function teamMode(config: Firebase, db: LocalDatabase) {
  const key = encodeURIComponent(config.web.apiKey);
  let token = { value: '', expires: 0 };
  let stop = () => {};
  let now: { uid: string; sync: () => Promise<unknown>; rest: ReturnType<typeof firestoreRest> } | null = null;

  /** The signed-in person as the shared records know them. */
  async function me(): Promise<Me> {
    const user = await auth.getUser(now!.uid);
    return { uid: user.uid, email: user.email!.toLowerCase(), displayName: user.displayName ?? user.email!, photoURL: user.photoURL ?? null };
  }

  async function idToken(): Promise<string> {
    if (token.expires > Date.now()) return token.value;
    const session = kept();
    if (!session) throw new Error('Not signed in');
    const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${key}`, {
      method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken }),
    });
    if (!res.ok) throw new Error(`Your sign-in has expired (${res.status}). Sign out and sign in again.`);
    const body = (await res.json()) as { id_token: string; refresh_token: string; expires_in: string };
    keep({ ...session, refreshToken: body.refresh_token });
    token = { value: body.id_token, expires: Date.now() + (Number(body.expires_in) - 60) * 1000 };
    return token.value;
  }

  /** Asks Firebase who an ID token belongs to; it refuses forged and expired ones. */
  async function who(value: string) {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: value }),
    });
    const user = res.ok ? ((await res.json()) as { users?: { localId: string; email?: string; emailVerified?: boolean; displayName?: string; photoUrl?: string; providerUserInfo?: { providerId: string }[] }[] }).users?.[0] : undefined;
    const email = user?.email?.toLowerCase();
    if (!user || !email || !user.emailVerified || !user.providerUserInfo?.some((p) => p.providerId === 'google.com')) {
      throw new SignInError('Sign in with a verified Google account.');
    }
    return { uid: user.localId, email, displayName: user.displayName ?? email, photoURL: user.photoUrl ?? null };
  }

  function start(uid: string) {
    stop();
    // Another person's copy does not stay on the PC.
    if (db.engine.meta('user') !== uid) {
      db.engine.reset();
      db.engine.setMeta('user', uid);
    }
    // What this person set aside when they last signed out (their automations and workflows, if the cloud lacks them).
    db.engine.unstash(uid);
    const rest = firestoreRest(config.web.projectId, idToken);
    const sync = createTeamSync(db.engine, rest, uid, console.error, config.web.projectId === MOVED_TO ? MOVED_TO : undefined);
    setTeamFiles(firestoreFiles(rest, uid));
    setTransferCloud({
      find: async (slug) => {
        const entry = await rest.get(`directory/${slug}`).catch(() => null);
        return entry ? { workspaceId: entry.workspaceId as string, name: entry.name as string, logoUrl: (entry.logoUrl as string | null) ?? null } : null;
      },
      part: async (id, i) => ((await rest.get(`transfers/${id}/parts/${i}`))?.data as string | undefined) ?? null,
      sync: () => sync.sync(),
    });
    const stopSync = sync.watch();
    const files = setInterval(() => void shareFiles().then(backupTeamFiles).catch((e: unknown) => console.error('File backup failed', e)), 60_000);
    files.unref();
    stop = () => { stopSync(); clearInterval(files); setTeamFiles(null); setTransferCloud(null); now = null; };
    now = { uid, sync: () => sync.sync(), rest };
    return sync;
  }

  /** Keeps the person's Google name and picture on their record in every workspace, where everyone else reads them. */
  async function showProfile(user: { uid: string; displayName?: string | null; photoURL?: string | null }) {
    const memberships = await db.collection(`users/${user.uid}/memberships`).limit(50).get();
    for (const m of memberships.docs) {
      const ref = db.doc(`workspaces/${m.id}/members/${user.uid}`);
      const snap = await ref.get();
      if (!snap.exists) continue;
      const patch = {
        ...(user.photoURL && snap.get('photoURL') !== user.photoURL ? { photoURL: user.photoURL } : {}),
        ...(user.displayName && snap.get('displayName') !== user.displayName ? { displayName: user.displayName } : {}),
      };
      if (Object.keys(patch).length) await ref.update(patch);
    }
  }

  /** Brings the data already on this PC along. A failure does not stop the sign-in. */
  async function move(owner: { uid: string; email?: string; displayName?: string }) {
    await moveLocalData(firestoreRest(config.web.projectId, idToken), { uid: owner.uid, email: owner.email!, displayName: owner.displayName ?? owner.email! })
      .catch((e: unknown) => console.error('The data on this PC was not moved yet', e));
  }

  /** The kept sign-in belongs to the project used before the move: it does not work in this one. */
  const signInNeeded = () => {
    const session = kept();
    return config.web.projectId === MOVED_TO && !!session && session.project !== MOVED_TO;
  };

  return {
    signInNeeded,

    /** Picks up the sign-in from last time. */
    resume() {
      const session = kept();
      if (session && !signInNeeded()) void auth.getUser(session.uid).then(async (user) => {
        await move(user);
        await start(session.uid).sync();
        await showProfile(user);
      }).then(shareFiles).catch((e: unknown) => console.error('Sync did not start', e));
    },

    async signIn(value: string, refreshToken: string) {
      const user = await who(value);
      if (!refreshToken) throw new SignInError('Sign in again from the app.');
      keep({ uid: user.uid, refreshToken, project: config.web.projectId });
      token = { value: '', expires: 0 };
      await move(user);
      const sync = start(user.uid);
      const record = { ...user, photoURL: user.photoURL ?? undefined, emailVerified: true };
      await auth.createUser(record).catch(() => auth.updateUser(user.uid, record));
      await sync.sync();
      const profile = db.doc(`users/${user.uid}`);
      const fields = { id: user.uid, displayName: user.displayName, email: user.email, photoURL: user.photoURL, updatedAt: Date.now() };
      if ((await profile.get()).exists) await profile.update({ displayName: fields.displayName, photoURL: fields.photoURL, updatedAt: fields.updatedAt });
      else await profile.set({ ...fields, createdAt: Date.now(), defaultWorkspaceId: null });
      await showProfile(user);
      return { ...user, token: await auth.createToken(user.uid) };
    },

    /** Throws unless the token is the signed-in person's own. */
    async confirm(value: string) {
      if ((await who(value)).uid !== kept()?.uid) throw new SignInError('That is a different account from the one signed in to Brainiac.');
    },

    /** The invitee's own actions, answered from Firestore; null when this PC should handle the action itself. */
    async action(name: string, caller: string, data: unknown): Promise<{ result: unknown } | null> {
      if (!['listMyInvites', 'acceptInvite', 'declineInvite'].includes(name) || caller !== now?.uid) return null;
      const invites = teamInvites(now.rest, await me());
      if (name === 'listMyInvites') return { result: await invites.list() };
      const { workspaceId = '', inviteId = '' } = (data ?? {}) as { workspaceId?: string; inviteId?: string };
      const result = name === 'acceptInvite' ? await invites.accept({ workspaceId, inviteId }) : await invites.decline({ workspaceId, inviteId });
      if (result) await now.sync();
      return { result };
    },

    /** After an invitation was written here: upload it, then have Firebase email the person. */
    async invited(email: string): Promise<boolean> {
      await now?.sync();
      return sendInviteEmail(config.web.apiKey, config.web.projectId, email);
    },

    signOut() {
      stop();
      stop = () => {};
      rmSync(file(), { force: true });
      token = { value: '', expires: 0 };
    },

    close: () => stop(),
  };
}

export type Team = ReturnType<typeof teamMode>;
