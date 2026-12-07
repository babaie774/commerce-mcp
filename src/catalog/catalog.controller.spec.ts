import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../test/mcp-harness.js';

describe('REST catalog API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('GET /api/products supports ?q= and filters', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/products?q=diamond%20ring&limit=3',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((p: { category: string }) => p.category === 'ring')).toBe(true);
  });

  it('GET /api/products returns 400 on bad input', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/products?min_price=500&max_price=10',
    });
    expect(res.statusCode).toBe(400);
  });

  it('GET /api/products/:sku returns 200 or 404', async () => {
    expect(
      (await h.app.inject({ method: 'GET', url: '/api/products/JW-RIN-0001' })).statusCode,
    ).toBe(200);
    expect((await h.app.inject({ method: 'GET', url: '/api/products/JW-NOPE-1' })).statusCode).toBe(
      404,
    );
  });

  it('GET /health reports the database and Redis', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'ok', db: 'up', redis: 'up' });
  });
});
