/**
 * Google sign-in. One person owns a vBot: the first Google account to sign in (or VBOT_ALLOWED_EMAIL) is mapped to
 * the owner, so data made before sign-in existed stays theirs.
 */
import { getDatabase } from '@yg/localdb/admin';
import { auth, OWNER_UID } from '../platform/auth.js';
import type { CloudConfig } from './config.js';
import { verifyGoogleToken } from './firestore.js';

export interface GoogleClaims { uid: string; email?: string; email_verified?: boolean; name?: string; picture?: string; firebase?: { sign_in_provider?: string; identities?: Record<string, unknown> } }

export class SignInError extends Error {}

export async function signInWithGoogle(
  config: NonNullable<CloudConfig['firebase']>,
  idToken: string,
  verify: (token: string) => Promise<GoogleClaims> = (t) => verifyGoogleToken(config, t),
) {
  const claims = await verify(idToken).catch(() => { throw new SignInError('That sign-in is not valid. Try again.'); });
  // Linking GitHub changes the sign-in method of later tokens, so the Google identity is what counts.
  const google = claims.firebase?.sign_in_provider === 'google.com' || !!claims.firebase?.identities?.['google.com'];
  const email = claims.email?.toLowerCase();
  if (!google || !email || !claims.email_verified) throw new SignInError('Sign in with a verified Google account.');

  const ref = getDatabase().doc('_server/owner');
  const claimed = (await ref.get()).get('firebaseUid') as string | undefined;
  if (config.allowedEmail ? email !== config.allowedEmail : claimed && claimed !== claims.uid) {
    throw new SignInError(`${email} does not own this vBot.`);
  }
  if (claimed !== claims.uid) await ref.set({ firebaseUid: claims.uid, email });

  const profile = { email, emailVerified: true, displayName: claims.name ?? email, photoURL: claims.picture ?? null };
  await auth.updateUser(OWNER_UID, { ...profile, photoURL: profile.photoURL ?? undefined });
  const { emailVerified: _, ...shown } = profile;
  await getDatabase().doc(`users/${OWNER_UID}`).set({ id: OWNER_UID, ...shown, updatedAt: Date.now() }, { merge: true });
  return { uid: OWNER_UID, ...shown, token: await auth.createToken(OWNER_UID) };
}
