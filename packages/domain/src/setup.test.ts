import { describe, expect, it } from 'vitest';
import { firebaseWebSchema, readFirebaseBlock, readTeamKey, teamKey } from './setup.js';

const web = { apiKey: 'AIzaTest_-1', authDomain: 'acme-team.firebaseapp.com', projectId: 'acme-team', appId: '1:123:web:ab12' };

describe('team key', () => {
  it('gives back the project it was made from', () => {
    expect(readTeamKey(`  ${teamKey(web)}\n`)).toEqual(web);
  });
  it('refuses anything else', () => {
    for (const bad of ['', 'brainiac1.', 'brainiac1.!!!', 'hello', teamKey({ ...web, projectId: 'x & calc' })]) expect(readTeamKey(bad)).toBeNull();
  });
});

it('refuses a project ID that could change a command', () => {
  expect(firebaseWebSchema.safeParse({ ...web, projectId: 'acme" & calc' }).success).toBe(false);
});

it('reads the block the Firebase console shows', () => {
  const block = `const firebaseConfig = {\n  apiKey: "${web.apiKey}",\n  authDomain: "${web.authDomain}",\n  projectId: "${web.projectId}",\n  appId: "${web.appId}"\n};`;
  expect(readFirebaseBlock(block)).toEqual(web);
});
