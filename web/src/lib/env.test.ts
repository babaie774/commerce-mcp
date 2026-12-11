import { describe, expect, it } from 'vitest';
import { loadWebEnv } from './env';
import { parseSearchQuery } from './schemas';

describe('loadWebEnv', () => {
  it('uses the local dev defaults', () => {
    expect(loadWebEnv({})).toMatchObject({
      apiUrl: 'http://localhost:3000',
      apiPublicUrl: 'http://localhost:3000',
      agent: { clientId: 'demo-agent' },
      approver: { clientId: 'demo-approver' },
    });
  });

  it('keeps the internal and public API URLs apart (Docker) and trims slashes', () => {
    const env = loadWebEnv({
      API_URL: 'http://api:3000/',
      API_PUBLIC_URL: 'http://localhost:3000',
    });
    expect(env.apiUrl).toBe('http://api:3000');
    expect(env.apiPublicUrl).toBe('http://localhost:3000');
  });

  it('refuses a bad URL', () => {
    expect(() => loadWebEnv({ API_URL: 'ftp://api' })).toThrow(/Bad web config/);
    expect(() => loadWebEnv({ API_URL: 'not a url' })).toThrow(/API_URL/);
  });
});

describe('parseSearchQuery', () => {
  it('keeps valid fields and drops bad ones instead of failing the page', () => {
    expect(
      parseSearchQuery({ q: ' ring ', category: 'ring', max_price: '2500', sort: 'price_asc' }),
    ).toEqual({ q: 'ring', category: 'ring', max_price: 2500, sort: 'price_asc' });
    expect(
      parseSearchQuery({
        q: ['a', 'b'],
        category: 'spaceship',
        max_price: '-4',
        sort: 'drop table',
      }),
    ).toEqual({ q: 'a' });
  });
});
