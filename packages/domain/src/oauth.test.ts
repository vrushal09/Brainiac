import { describe, expect, it } from 'vitest';
import { canonicalResource, checkClientMetadata, parseOAuthScopes, redirectUriMatches, validClientIdUrl, validRedirectUri } from './oauth.js';

describe('oauth helpers', () => {
  it('parses scopes and never grants admin', () => {
    expect(parseOAuthScopes('', ['read'])).toEqual(['read']);
    expect(parseOAuthScopes('read issues:write read', ['read', 'issues:write'])).toEqual(['read', 'issues:write']);
    expect(parseOAuthScopes('admin', ['read', 'admin'])).toBeNull();
    expect(parseOAuthScopes('issues:write', ['read'])).toBeNull();
    expect(parseOAuthScopes('offline_access', ['read'])).toBeNull();
  });
  it('validates client id URLs', () => {
    expect(validClientIdUrl('https://app.example.com/oauth/client.json')).toBe(true);
    for (const bad of ['http://app.example.com/c.json', 'https://app.example.com', 'https://app.example.com/', 'https://u:p@app.example.com/c',
      'https://app.example.com/a/../c', 'https://app.example.com/c#x', 'https://app.example.com/%2e%2e/c', 'https://app.example.com/a b']) {
      expect(validClientIdUrl(bad), bad).toBe(false);
    }
  });
  it('accepts https or loopback http redirects and matches exactly (loopback port may vary)', () => {
    expect(validRedirectUri('https://app.example.com/cb')).toBe(true);
    expect(validRedirectUri('http://127.0.0.1:4000/cb')).toBe(true);
    expect(validRedirectUri('http://evil.example.com/cb')).toBe(false);
    expect(validRedirectUri('https://app.example.com/cb#frag')).toBe(false);
    const reg = ['https://app.example.com/cb', 'http://127.0.0.1/callback'];
    expect(redirectUriMatches(reg, 'https://app.example.com/cb')).toBe(true);
    expect(redirectUriMatches(reg, 'https://app.example.com/cb?x=1')).toBe(false);
    expect(redirectUriMatches(reg, 'https://app.example.com/cb/')).toBe(false);
    expect(redirectUriMatches(reg, 'http://127.0.0.1:53111/callback')).toBe(true);
    expect(redirectUriMatches(reg, 'http://127.0.0.1:53111/other')).toBe(false);
    expect(redirectUriMatches(reg, 'http://localhost:53111/callback')).toBe(false);
  });
  it('canonicalizes resource indicators', () => {
    expect(canonicalResource('HTTPS://Brainiac.Example.com/mcp/')).toBe('https://brainiac.example.com/mcp');
    expect(canonicalResource('https://brainiac.example.com/mcp#x')).toBeNull();
    expect(canonicalResource('brainiac.example.com/mcp')).toBeNull();
  });
  it('checks client metadata documents', () => {
    const id = 'https://app.example.com/client.json';
    expect(checkClientMetadata(id, { client_id: id, client_name: 'App', redirect_uris: ['https://app.example.com/cb'] }).ok).toBe(true);
    expect(checkClientMetadata(id, { client_id: id + 'x', client_name: 'App', redirect_uris: ['https://app.example.com/cb'] }).ok).toBe(false);
    expect(checkClientMetadata(id, { client_id: id, client_name: 'App', redirect_uris: ['http://evil.example/cb'] }).ok).toBe(false);
    expect(checkClientMetadata(id, { client_id: id, redirect_uris: ['https://app.example.com/cb'] }).ok).toBe(false);
  });
});
