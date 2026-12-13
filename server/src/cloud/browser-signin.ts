/**
 * Sign-in in the system browser. The app asks for a link to the hosted page, that page posts the result back to this
 * server, and the app collects it. A one-time random `state` ties the three together.
 */
import { randomBytes } from 'node:crypto';
import type { CloudConfig } from './config.js';
import { SignInError, signInWithGoogle, type GoogleClaims } from './signin.js';
import type { Team } from './team.js';

export type Provider = 'google' | 'github';
type Result = { session: Awaited<ReturnType<typeof signInWithGoogle> | ReturnType<Team['signIn']>> } | { githubToken: string } | { error: string };

const LIFETIME = 10 * 60_000;

export function browserSignIn(
  config: NonNullable<CloudConfig['firebase']>,
  port: number,
  verify?: (token: string) => Promise<GoogleClaims>,
  team?: Team | null,
) {
  const waiting = new Map<string, { provider: Provider; expires: number; result?: Result }>();
  const live = (state: string) => {
    const entry = waiting.get(state);
    if (entry && entry.expires > Date.now()) return entry;
    waiting.delete(state);
    return null;
  };

  return {
    /** The page to open in the browser. */
    start(provider: Provider) {
      for (const key of waiting.keys()) live(key);
      if (waiting.size >= 20) waiting.delete(waiting.keys().next().value!);
      const state = randomBytes(24).toString('base64url');
      waiting.set(state, { provider, expires: Date.now() + LIFETIME });
      return { state, url: `https://${config.web.projectId}.web.app/?${new URLSearchParams({ state, port: String(port), provider })}` };
    },

    /** What the hosted page posted. Returns a problem to show in the browser, or null. */
    async finish(body: { state?: unknown; idToken?: unknown; githubToken?: unknown; refreshToken?: unknown }): Promise<string | null> {
      const entry = live(String(body.state));
      if (!entry || entry.result) return 'This sign-in link has expired. Start again from the vBot app.';
      try {
        // Both kinds prove who is asking: the owner, or in team mode the person already signed in.
        const idToken = String(body.idToken);
        if (entry.provider === 'google') {
          entry.result = { session: team ? await team.signIn(idToken, String(body.refreshToken ?? '')) : await signInWithGoogle(config, idToken, verify) };
          return null;
        }
        if (team) await team.confirm(idToken);
        else await signInWithGoogle(config, idToken, verify);
        if (typeof body.githubToken === 'string' && body.githubToken) entry.result = { githubToken: body.githubToken };
        else entry.result = { error: 'GitHub did not return a token' };
      } catch (error) {
        if (!(error instanceof SignInError)) throw error;
        entry.result = { error: error.message };
      }
      return 'error' in entry.result ? entry.result.error : null;
    },

    /** Handed out once; null while the browser is still busy. */
    collect(state: string): Result | null {
      const entry = live(state);
      if (!entry) return { error: 'The sign-in took too long. Try again.' };
      if (!entry.result) return null;
      waiting.delete(state);
      return entry.result;
    },
  };
}
