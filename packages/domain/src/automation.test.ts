import { describe, expect, it } from 'vitest';
import { mergeBlocker } from './agents.js';
import { parseRepositoryPick, pickRepository, repositoryPickPrompt, repoSlug, userAgentPriority, userParallelLimit } from './automation.js';
import { DEFAULT_USER_PARALLEL, MAX_USER_PARALLEL } from './automation-modes.js';

const repo = (id: string, name: string, over: { teamIds?: string[]; keywords?: string[] } = {}) =>
  ({ id, name, repoUrl: `https://github.com/acme/${name}`, teamIds: [], keywords: [], description: '', ...over });
const task = (description: string, labels: string[] = [], title = 'Fix it') => ({ teamId: 't1', title, description, labels });

describe('pickRepository', () => {
  const repos = [repo('w', 'web', { keywords: ['login page'] }), repo('a', 'web-admin'), repo('m', 'mobile')];

  it('takes the only repository of the project', () => {
    expect(pickRepository(task(''), [repo('w', 'web'), repo('o', 'other', { teamIds: ['t2'] })])).toMatchObject({ repoId: 'w' });
    expect(pickRepository(task(''), [repo('o', 'other', { teamIds: ['t2'] })])).toEqual({ repoId: null, candidates: [] });
  });
  it('reads a label, a link, a name or a keyword, matching whole words', () => {
    expect(pickRepository(task('', ['repo:mobile']), repos)).toMatchObject({ repoId: 'm' });
    expect(pickRepository(task('see https://github.com/acme/web-admin/pull/3'), repos)).toMatchObject({ repoId: 'a' });
    expect(pickRepository(task('the Login page is broken'), repos)).toMatchObject({ repoId: 'w' });
    expect(pickRepository(task('the webhooks fail on mobile'), repos)).toMatchObject({ repoId: 'm' });
  });
  it('never guesses between several', () => {
    expect(pickRepository(task('change web and mobile'), repos)).toEqual({ repoId: null, candidates: ['w', 'm'] });
    expect(pickRepository(task('something is slow'), repos)).toEqual({ repoId: null, candidates: ['w', 'a', 'm'] });
  });
});

describe('asking the agent', () => {
  it('lists the repositories and accepts only one of them', () => {
    const prompt = repositoryPickPrompt({ identifier: 'ENG-1', title: 'T', description: 'D' }, [repo('w', 'web')]);
    expect(prompt).toContain('id w: web (acme/web)');
    expect(parseRepositoryPick('Sure.\n{"repoId":"w","reason":"UI"}', ['w'])).toEqual({ repoId: 'w', reason: 'UI' });
    expect(parseRepositoryPick('{"repoId":"zzz"}', ['w'])).toBeNull();
    expect(parseRepositoryPick('{"repoId":null}', ['w'])).toBeNull();
  });
});

describe('merging', () => {
  it('explains why a pull request cannot merge', () => {
    expect(mergeBlocker({ state: 'open', checks: 'passing', mergeableState: 'clean' })).toBeNull();
    expect(mergeBlocker({ state: 'open', checks: 'failing', mergeableState: 'unstable' })).toBe('Checks are failing');
    expect(mergeBlocker({ state: 'open', checks: 'none', mergeableState: 'clean', settling: true })).toMatch(/start the checks/);
    expect(mergeBlocker({ state: 'open', checks: 'none', mergeableState: 'dirty' })).toMatch(/conflicts/);
    expect(mergeBlocker({ state: 'merged', checks: 'none', mergeableState: 'unknown' })).toBe('Already merged');
    expect(repoSlug('https://github.com/Acme/Web.git')).toBe('acme/web');
  });
});

describe('userParallelLimit', () => {
  it('uses the chosen number, within the allowed range', () => {
    expect(userParallelLimit({ maxParallel: 4 })).toBe(4);
    expect(userParallelLimit({ maxParallel: 99 })).toBe(MAX_USER_PARALLEL);
  });
  it('falls back to the default', () => {
    expect(userParallelLimit(undefined)).toBe(DEFAULT_USER_PARALLEL);
    expect(userParallelLimit({})).toBe(DEFAULT_USER_PARALLEL);
    expect(userParallelLimit({ maxParallel: 0 })).toBe(DEFAULT_USER_PARALLEL);
  });
});

describe('userAgentPriority', () => {
  it('uses saved priority first, else fallback, else active auto-start agent', () => {
    expect(userAgentPriority({ priority: ['antigravity', 'codex', 'claude'], agent: 'claude', mode: 'auto' }, 'claude')).toEqual(['antigravity', 'codex', 'claude']);
    expect(userAgentPriority({ agent: 'claude', mode: 'off' }, 'antigravity')).toEqual(['antigravity', 'claude', 'codex']);
    expect(userAgentPriority({ agent: 'codex', mode: 'auto' })).toEqual(['codex', 'claude', 'antigravity']);
    expect(userAgentPriority(undefined)).toEqual(['claude', 'codex', 'antigravity']);
  });
});
