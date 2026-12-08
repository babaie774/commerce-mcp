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
  it('refuses the dev approver key in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/APPROVER_API_KEY/);
    expect(() => loadEnv({ APPROVER_API_KEY: 'short' })).toThrow(/APPROVER_API_KEY/);
    const env = loadEnv({ NODE_ENV: 'production', APPROVER_API_KEY: 'a-long-real-secret-123' });
    expect(env.CHECKOUT_APPROVAL_TTL_SECONDS).toBe(900);
  });
});
