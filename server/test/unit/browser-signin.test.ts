import { describe, expect, it } from 'vitest';
import { browserSignIn, SignInError } from '../../src/cloud/browser-signin.js';
import type { Team } from '../../src/cloud/team.js';

const config = { web: { apiKey: 'k', authDomain: 'd', projectId: 'demo-x', appId: 'a' }, serviceAccount: null };
const team = {
  signIn: async (idToken: string) => {
    if (idToken !== 'good') throw new SignInError('Sign in with a verified Google account.');
    return { uid: 'u', email: 'u@example.test', displayName: 'U', photoURL: null, token: 's' };
  },
  confirm: async (idToken: string) => { if (idToken !== 'good') throw new SignInError('That is a different account.'); },
} as unknown as Team;
const flow = browserSignIn(config, 47100, team);

describe('sign-in in the browser', () => {
  it('links to the hosted page and hands the session out once', async () => {
    const { state, url } = flow.start('google');
    expect(url).toBe(`https://demo-x.web.app/?state=${state}&port=47100&provider=google`);
    expect(flow.collect(state)).toBeNull();
    expect(await flow.finish({ state, idToken: 'good' })).toBeNull();
    expect(flow.collect(state)).toMatchObject({ session: { email: 'u@example.test' } });
    expect(flow.collect(state)).toHaveProperty('error');
  });

  it('refuses an unknown state and a different account', async () => {
    expect(await flow.finish({ state: 'made-up', idToken: 'good' })).toMatch(/expired/);
    const { state } = flow.start('github');
    expect(await flow.finish({ state, idToken: 'bad', githubToken: 'gho' })).toMatch(/different account/);
    expect(flow.collect(state)).not.toHaveProperty('githubToken');
  });
});
