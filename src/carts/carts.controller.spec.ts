import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../test/mcp-harness.js';

describe('REST cart API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const post = (url: string, payload?: object, headers: Record<string, string> = {}) =>
    h.app.inject({ method: 'POST', url, payload, headers });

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
    const get = await h.app.inject({ method: 'GET', url: `/api/carts/${id}` });
    expect(get.statusCode).toBe(200);
    expect(get.json().cart_id).toBe(id);
  });

  it('maps errors to HTTP codes: 400 bad input, 404 unknown, 409 key reuse', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/api/carts/not-a-uuid' })).statusCode).toBe(
      400,
    );
    const ghost = await h.app.inject({
      method: 'GET',
      url: '/api/carts/99999999-9999-4999-8999-999999999999',
    });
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
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().items).toHaveLength(0);
  });
});
