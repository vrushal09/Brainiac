import { describe, expect, it } from 'vitest';
import { parsePreview, PREVIEW_REQUEST } from './agents.js';

describe('parsePreview', () => {
  it('reads the last PREVIEW line', () => {
    expect(parsePreview('Ready.\n**PREVIEW: http://localhost:3000 | web | npm run dev**')).toEqual({ url: 'http://localhost:3000', folder: 'web', command: ['npm', 'run', 'dev'] });
  });
  it('refuses anything that is not a local package command', () => {
    for (const line of [
      'PREVIEW: http://example.com:80 | . | npm run dev',
      'PREVIEW: http://localhost:3000 | ../.. | npm run dev',
      'PREVIEW: http://localhost:3000 | . | powershell -c calc',
      'PREVIEW: http://localhost:3000 | . | npm run dev && calc',
    ]) expect(parsePreview(line)).toBeNull();
  });
  it('does not treat the request itself as a preview', () => {
    expect(parsePreview(PREVIEW_REQUEST)).toBeNull();
  });
});
