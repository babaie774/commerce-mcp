import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

describe('loadEnv', () => {
  it('applies defaults', () => {
    expect(loadEnv({})).toMatchObject({ PORT: 3000, SEARCH_MAX_LIMIT: 20 });
  });
  it('fails fast on bad values', () => {
    expect(() => loadEnv({ PORT: 'abc' })).toThrow(/Invalid environment: PORT/);
    expect(() => loadEnv({ DATABASE_URL: 'not a url' })).toThrow(/DATABASE_URL/);
  });
  it('refuses the dev authorization server in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/AUTH_MODE/);
    expect(() => loadEnv({ NODE_ENV: 'production', AUTH_MODE: 'external' })).toThrow(
      /OAUTH_ISSUER/,
    );
    const env = loadEnv({
      NODE_ENV: 'production',
      AUTH_MODE: 'external',
      OAUTH_ISSUER: 'https://id.example.com/',
      OAUTH_JWKS_URL: 'https://id.example.com/.well-known/jwks.json',
      PUBLIC_BASE_URL: 'https://shop.example.com/',
    });
    expect(env.PUBLIC_BASE_URL).toBe('https://shop.example.com');
    expect(env.CHECKOUT_APPROVAL_TTL_SECONDS).toBe(900);
  });
  it('rejects short dev client secrets', () => {
    expect(() => loadEnv({ DEV_AGENT_CLIENT_SECRET: 'short' })).toThrow(/DEV_AGENT_CLIENT_SECRET/);
  });
});
