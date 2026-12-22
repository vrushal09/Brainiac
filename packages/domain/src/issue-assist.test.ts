import { describe, expect, it } from 'vitest';
import { buildImprovePrompt, buildLabelPrompt, parseImproved, parseLabelIds } from './issue-assist.js';

const labels = [{ id: 'a', name: 'Bug' }, { id: 'b', name: 'Feature' }, { id: 'c', name: 'Docs' }];

describe('issue assist', () => {
  it('puts the text and labels in the prompts', () => {
    expect(buildImprovePrompt('fix login', 'it crashes')).toContain('fix login');
    const p = buildLabelPrompt('fix login', 'it crashes', labels);
    expect(p).toContain('a: Bug');
    expect(p).toContain('it crashes');
  });
  it('reads an improved text, also from a fenced reply', () => {
    expect(parseImproved('```json\n{"title":" Fix  login ","description":"- a\\n- b"}\n```')).toEqual({ title: 'Fix login', description: '- a\n- b' });
    expect(parseImproved('{"title":"T"}')).toEqual({ title: 'T', description: '' });
  });
  it('refuses a reply without a title', () => {
    expect(parseImproved('sorry')).toBeNull();
    expect(parseImproved('{"title":"  "}')).toBeNull();
    expect(parseImproved('{"description":"x"}')).toBeNull();
  });
  it('keeps only known label ids, once each, at most three', () => {
    expect(parseLabelIds('["a","zzz","a","b"]', labels)).toEqual(['a', 'b']);
    expect(parseLabelIds('["a","b","c","a"]', [...labels, { id: 'd', name: 'D' }])).toEqual(['a', 'b', 'c']);
    expect(parseLabelIds('none', labels)).toEqual([]);
    expect(parseLabelIds('{"a":1}', labels)).toEqual([]);
  });
});
