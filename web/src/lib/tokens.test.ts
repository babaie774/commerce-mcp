import { describe, expect, it, vi } from 'vitest';
import { TokenSource } from './tokens';

const tokenResponse = (token: string, expires_in = 600) =>
  new Response(JSON.stringify({ access_token: token, token_type: 'Bearer', expires_in }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function source(fetchImpl: ReturnType<typeof vi.fn>, now = () => 0) {
  return new TokenSource({
    tokenUrl: 'http://api.test/oauth/token',
    clientId: 'demo-approver',
    clientSecret: 'super-secret-value',
    resource: 'http://api.test/api',
    scope: 'orders:approve',
    fetch: fetchImpl as never,
    now,
  });
}

describe('TokenSource', () => {
  it('sends a client credentials request with the resource and scope', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(tokenResponse('t1'));
    expect(await source(fetchImpl).get()).toBe('t1');
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/oauth/token');
    const form = new URLSearchParams(init.body as string);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: 'client_credentials',
      resource: 'http://api.test/api',
      scope: 'orders:approve',
    });
    const auth = (init.headers as Record<string, string>).authorization;
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe(
      'demo-approver:super-secret-value',
    );
  });

  it('reuses the token until 30 s before it expires, then gets a new one', async () => {
    let now = 0;
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse('t1', 600))
      .mockResolvedValueOnce(tokenResponse('t2', 600));
    const s = source(fetchImpl, () => now);
    expect(await s.get()).toBe('t1');
    now = 569_000;
    expect(await s.get()).toBe('t1');
    now = 571_000;
    expect(await s.get()).toBe('t2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('parallel callers share one request; invalidate forces a new one', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse('t1'))
      .mockResolvedValueOnce(tokenResponse('t2'));
    const s = source(fetchImpl);
    expect(await Promise.all([s.get(), s.get(), s.get()])).toEqual(['t1', 't1', 't1']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    s.invalidate();
    expect(await s.get()).toBe('t2');
  });

  it('fails with a message that never contains the secret, and can retry later', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 }),
      )
      .mockResolvedValueOnce(tokenResponse('t1'));
    const s = source(fetchImpl);
    const err = await s.get().catch((e: Error) => e);
    expect((err as Error).message).toMatch(/demo-approver failed: HTTP 401 invalid_client/);
    expect((err as Error).message).not.toContain('super-secret-value');
    expect(await s.get()).toBe('t1');
  });
});
