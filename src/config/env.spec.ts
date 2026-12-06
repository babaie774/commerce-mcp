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
});
