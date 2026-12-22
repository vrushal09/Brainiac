import { describe, expect, it } from 'vitest';
import { parseCloudConfig, resolveCloudConfig } from '../../src/cloud/config.js';

const web = { apiKey: 'k', authDomain: 'acme-team.firebaseapp.com', projectId: 'acme-team', appId: '1:1:web:ab' };
const none = parseCloudConfig({});

describe('first-run choice', () => {
  it('turns the cloud off for Local host', () => {
    expect(resolveCloudConfig(none, { mode: 'local' }).firebase).toBeNull();
  });
  it('uses the chosen project, unless an env file names one', () => {
    const choice = { mode: 'cloud' as const, firebase: web };
    expect(resolveCloudConfig(none, choice).firebase?.web.projectId).toBe('acme-team');
    const env = parseCloudConfig({ FIREBASE_API_KEY: 'e', FIREBASE_AUTH_DOMAIN: 'e', FIREBASE_PROJECT_ID: 'from-env', FIREBASE_APP_ID: 'e' });
    expect(resolveCloudConfig(env, choice).firebase?.web.projectId).toBe('from-env');
  });
  it('moves a PC that chose the retired project to the built-in one', () => {
    const choice = { mode: 'cloud' as const, firebase: { ...web, projectId: 'datacomb-test-01' } };
    expect(resolveCloudConfig(none, choice).firebase?.web.projectId).toBe('lockify-72a3a');
  });
  it('keeps the cloud off while the first screen is asking', () => {
    expect(resolveCloudConfig(none, null, true).firebase).toBeNull();
  });
  it('keeps the cloud off on a disconnected PC', () => {
    expect(resolveCloudConfig(none, { mode: 'ask' }, true).firebase).toBeNull();
  });
  it('keeps the built-in project for a PC that used it before', () => {
    expect(resolveCloudConfig(none, null).firebase).not.toBeNull();
  });
});
