import { afterAll, describe, expect, it } from 'vitest';
import { browserSignIn } from '../../src/cloud/browser-signin.js';

process.env.YG_DB_FILE = ':memory:';
const config = { web: { apiKey: 'k', authDomain: 'd', projectId: 'demo-x', appId: 'a' }, serviceAccount: { project_id: 'demo-x', client_email: 'e', private_key: 'p' }, allowedEmail: null };
const claims = (uid: string) => async () => ({ uid, email: `${uid}@example.test`, email_verified: true, firebase: { sign_in_provider: 'google.com' } });
let who = 'owner';
const flow = browserSignIn(config, 47100, () => claims(who)());

describe('sign-in in the browser', () => {
  afterAll(() => { who = 'owner'; });

  it('links to the hosted page and hands the session out once', async () => {
    const { state, url } = flow.start('google');
    expect(url).toBe(`https://demo-x.web.app/?state=${state}&port=47100&provider=google`);
    expect(flow.collect(state)).toBeNull();
    expect(await flow.finish({ state, idToken: 't' })).toBeNull();
    expect(flow.collect(state)).toMatchObject({ session: { email: 'owner@example.test' } });
    expect(flow.collect(state)).toHaveProperty('error');
  });

  it('refuses an unknown state and anyone but the owner', async () => {
    expect(await flow.finish({ state: 'made-up', idToken: 't' })).toMatch(/expired/);
    who = 'stranger';
    const { state } = flow.start('github');
    expect(await flow.finish({ state, idToken: 't', githubToken: 'gho' })).toMatch(/does not own/);
    expect(flow.collect(state)).not.toHaveProperty('githubToken');
  });
});
