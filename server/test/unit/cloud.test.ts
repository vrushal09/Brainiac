import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Timestamp } from '@yg/localdb/values';
import { parseCloudConfig } from '../../src/cloud/config.js';
import { toRemote } from '../../src/cloud/firestore.js';
import { ikSignedUrl } from '../../src/cloud/imagekit.js';

describe('cloud data', () => {
  it('keeps timestamps and wraps nested arrays', () => {
    const at = Timestamp.fromMillis(1000);
    expect(toRemote({ at, grid: [[1], [2]] })).toMatchObject({ grid: [{ $array: [1] }, { $array: [2] }] });
  });
});

describe('cloud settings', () => {
  it('treats placeholders as not set', () => {
    const env = { FIREBASE_API_KEY: 'replace_me', IMAGEKIT_PUBLIC_KEY: 'p', IMAGEKIT_PRIVATE_KEY: 'replace_me', IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/x' };
    expect(parseCloudConfig(env, '.')).toEqual({ firebase: null, imagekit: null });
  });

  it('signs private ImageKit links', () => {
    const url = ikSignedUrl({ publicKey: 'p', privateKey: 'secret', urlEndpoint: 'https://ik.imagekit.io/x/' }, '/vbot/file', 1_000_000);
    const signature = createHmac('sha1', 'secret').update('vbot/file1300').digest('hex');
    expect(url).toBe(`https://ik.imagekit.io/x/vbot/file?ik-t=1300&ik-s=${signature}`);
  });
});
