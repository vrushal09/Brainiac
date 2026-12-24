import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseCloudConfig } from '../../src/cloud/config.js';
import { ikSignedUrl } from '../../src/cloud/imagekit.js';

describe('cloud settings', () => {
  it('treats placeholders as not set', () => {
    const env = { FIREBASE_API_KEY: 'replace_me', IMAGEKIT_PUBLIC_KEY: 'p', IMAGEKIT_PRIVATE_KEY: 'replace_me', IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/x' };
    expect(parseCloudConfig(env)).toEqual({ firebase: null, imagekit: null });
  });

  it('signs private ImageKit links', () => {
    const url = ikSignedUrl({ publicKey: 'p', privateKey: 'secret', urlEndpoint: 'https://ik.imagekit.io/x/' }, '/brainiac/file', 1_000_000);
    const signature = createHmac('sha1', 'secret').update('brainiac/file1300').digest('hex');
    expect(url).toBe(`https://ik.imagekit.io/x/brainiac/file?ik-t=1300&ik-s=${signature}`);
  });
});
