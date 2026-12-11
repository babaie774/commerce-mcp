import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../test/mcp-harness.js';

const LIMIT = 5;
const run = Date.now(); // unique users per run: counters live in Redis for the whole window

/** The real app with a small limit: POST /mcp and the REST cart/order routes answer 429. */
describe('Per-token rate limit (Redis, fixed window)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ RATE_LIMIT_MAX: String(LIMIT), RATE_LIMIT_WINDOW_SECONDS: '3600' });
  });
  afterAll(async () => {
    await h.close();
  });

  const rpc = (token: string) =>
    fetch(`${h.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

  it('POST /mcp: 429 with Retry-After after the limit, other users are not affected', async () => {
    const token = await h.userToken(`rl-mcp-user-${run}`, 'mcp');
    const codes: number[] = [];
    for (let i = 0; i < LIMIT; i++) codes.push((await rpc(token)).status);
    expect(codes).toEqual(Array(LIMIT).fill(200));

    const limited = await rpc(token);
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3600);
    const body = (await limited.json()) as { error: { message: string } };
    expect(body.error.message).toMatch(/Rate limit reached/);

    // A new token for the same user does not reset the budget.
    expect((await rpc(await h.userToken(`rl-mcp-user-${run}`, 'mcp'))).status).toBe(429);
    // Another user has its own budget.
    expect((await rpc(await h.userToken(`rl-other-user-${run}`, 'mcp'))).status).toBe(200);
  });

  it('REST cart and order routes: 429 with Retry-After after the limit', async () => {
    const auth = { authorization: `Bearer ${await h.userToken(`rl-rest-user-${run}`, 'api')}` };
    const cart = await h.app.inject({ method: 'POST', url: '/api/carts', headers: auth });
    expect(cart.statusCode).toBe(201);
    const id = cart.json().cart_id;
    for (let i = 1; i < LIMIT; i++) {
      const res = await h.app.inject({ method: 'GET', url: `/api/carts/${id}`, headers: auth });
      expect(res.statusCode).toBe(200);
    }
    const limited = await h.app.inject({ method: 'GET', url: `/api/carts/${id}`, headers: auth });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(limited.json().code).toBe('rate_limited');
    const order = await h.app.inject({
      method: 'GET',
      url: '/api/orders/99999999-9999-4999-8999-999999999999',
      headers: auth,
    });
    expect(order.statusCode).toBe(429);
    // The public catalog has no token and no per-token limit.
    const catalog = await h.app.inject({ method: 'GET', url: '/api/products?limit=1' });
    expect(catalog.statusCode).toBe(200);
  });
});
