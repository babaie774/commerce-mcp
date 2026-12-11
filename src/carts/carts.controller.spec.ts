import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../test/mcp-harness.js';

describe('REST cart API', () => {
  let h: Harness;
  let auth: Record<string, string>; // demo-agent token for /api with all cart scopes
  beforeAll(async () => {
    h = await startHarness();
    auth = await h.agentApi();
  });
  afterAll(async () => {
    await h.close();
  });

  const post = (url: string, payload?: object, headers: Record<string, string> = {}) =>
    h.app.inject({ method: 'POST', url, payload, headers: { ...auth, ...headers } });
  const get = (url: string, headers: Record<string, string> = auth) =>
    h.app.inject({ method: 'GET', url, headers });

  it('create, add (with Idempotency-Key header), get', async () => {
    const created = await post('/api/carts', undefined, { 'idempotency-key': 'rest-cart-0001' });
    expect(created.statusCode).toBe(201);
    const again = await post('/api/carts', undefined, { 'idempotency-key': 'rest-cart-0001' });
    expect(again.json().cart_id).toBe(created.json().cart_id);
    const id = created.json().cart_id;

    const headers = { 'idempotency-key': 'rest-add-0001' };
    const add = await post(`/api/carts/${id}/items`, { sku: 'JW-RIN-0001', quantity: 1 }, headers);
    // JW-RIN-0001 may be sold out in the seed; either way the API must answer cleanly.
    expect([200, 422]).toContain(add.statusCode);
    if (add.statusCode === 200) {
      const retry = await post(
        `/api/carts/${id}/items`,
        { sku: 'JW-RIN-0001', quantity: 1 },
        headers,
      );
      expect(retry.json()).toMatchObject({ item_count: 1, idempotent_replay: true });
    }
    const read = await get(`/api/carts/${id}`);
    expect(read.statusCode).toBe(200);
    expect(read.json().cart_id).toBe(id);
  });

  it('maps errors to HTTP codes: 400 bad input, 404 unknown, 409 key reuse', async () => {
    expect((await get('/api/carts/not-a-uuid')).statusCode).toBe(400);
    const ghost = await get('/api/carts/99999999-9999-4999-8999-999999999999');
    expect(ghost.statusCode).toBe(404);
    expect(ghost.json().code).toBe('cart_not_found');

    const id = (await post('/api/carts')).json().cart_id;
    const search = await h.app.inject({
      method: 'GET',
      url: '/api/products?limit=1&sort=price_asc',
    });
    const sku = search.json().items[0].sku;
    const headers = { 'idempotency-key': 'rest-add-0002' };
    expect((await post(`/api/carts/${id}/items`, { sku, quantity: 1 }, headers)).statusCode).toBe(
      200,
    );
    const reuse = await post(`/api/carts/${id}/items`, { sku, quantity: 2 }, headers);
    expect(reuse.statusCode).toBe(409);
    expect(reuse.json().code).toBe('idempotency_conflict');

    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/api/carts/${id}/items`,
      payload: { sku, quantity: 0 },
      headers: auth,
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().items).toHaveLength(0);
  });

  it('every cart route needs a bearer token for /api: 401 without one, 403 without the scope', async () => {
    const id = (await post('/api/carts')).json().cart_id;
    const routes = [
      { method: 'POST' as const, url: '/api/carts' },
      { method: 'GET' as const, url: `/api/carts/${id}` },
      { method: 'POST' as const, url: `/api/carts/${id}/items`, payload: { sku: 'JW-RIN-0001' } },
      {
        method: 'PATCH' as const,
        url: `/api/carts/${id}/items`,
        payload: { sku: 'JW-RIN-0001', quantity: 0 },
      },
    ];
    for (const r of routes) {
      const res = await h.app.inject(r);
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
      expect(res.headers['www-authenticate']).toContain(
        `resource_metadata="${h.baseUrl}/.well-known/oauth-protected-resource/api"`,
      );
    }
    // A token for /mcp is the wrong audience for the REST API.
    const mcpToken = await h.token({ clientId: 'demo-agent', resource: 'mcp' });
    const wrongAud = await get(`/api/carts/${id}`, { authorization: `Bearer ${mcpToken}` });
    expect(wrongAud.statusCode).toBe(401);
    // Read-only token: can read the cart, cannot change it.
    const readOnly = await h.agentApi('cart:read');
    expect((await get(`/api/carts/${id}`, readOnly)).statusCode).toBe(200);
    const write = await h.app.inject({ method: 'POST', url: '/api/carts', headers: readOnly });
    expect(write.statusCode).toBe(403);
    expect(write.headers['www-authenticate']).toContain('scope="cart:write"');
  });

  it("user B cannot read or change user A's cart (404, same as a cart that does not exist)", async () => {
    const id = (await post('/api/carts')).json().cart_id;
    const sku = (
      await h.app.inject({ method: 'GET', url: '/api/products?limit=1&sort=price_asc' })
    ).json().items[0].sku;
    expect((await post(`/api/carts/${id}/items`, { sku, quantity: 1 })).statusCode).toBe(200);

    const userB = { authorization: `Bearer ${await h.userToken('user-b', 'api')}` };
    const ghost = (await get('/api/carts/99999999-9999-4999-8999-999999999999', userB)).json();
    const read = await get(`/api/carts/${id}`, userB);
    expect(read.statusCode).toBe(404);
    // Same code as a cart that never existed, so B cannot even learn that the id is real.
    expect(read.json().code).toBe(ghost.code);
    expect((await post(`/api/carts/${id}/items`, { sku, quantity: 1 }, userB)).statusCode).toBe(
      404,
    );
    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/api/carts/${id}/items`,
      payload: { sku, quantity: 0 },
      headers: userB,
    });
    expect(patch.statusCode).toBe(404);
    // A's cart did not change.
    expect((await get(`/api/carts/${id}`)).json().item_count).toBe(1);
  });
});
