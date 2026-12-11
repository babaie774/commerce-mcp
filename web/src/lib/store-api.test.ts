import { describe, expect, it, vi } from 'vitest';
import { ApiError, StoreApi } from './store-api';
import type { TokenSource } from './tokens';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(...responses: Response[]) {
  const fetchImpl = vi.fn();
  for (const r of responses) fetchImpl.mockResolvedValueOnce(r);
  let n = 0;
  const tokens = {
    get: vi.fn(async () => `tok-${++n}`),
    invalidate: vi.fn(),
  } as unknown as TokenSource & {
    get: ReturnType<typeof vi.fn>;
    invalidate: ReturnType<typeof vi.fn>;
  };
  const api = new StoreApi('http://api.test', tokens, fetchImpl as never);
  const call = (i: number) => fetchImpl.mock.calls[i] as [string, RequestInit];
  const headers = (i: number) => call(i)[1].headers as Record<string, string>;
  return { api, fetchImpl, tokens, call, headers };
}

describe('StoreApi', () => {
  it('search builds the query with the API field names and sends no token', async () => {
    const { api, call, headers } = setup(json(200, { items: [], total: 0 }));
    await api.search({
      q: 'sapphire pendant',
      category: 'pendant',
      max_price: 2000,
      sort: 'price_asc',
    });
    const url = new URL(call(0)[0]);
    expect(url.pathname).toBe('/api/products');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: '12',
      query: 'sapphire pendant',
      category: 'pendant',
      max_price: '2000',
      sort: 'price_asc',
    });
    expect(headers(0).authorization).toBeUndefined();
  });

  it('cart writes carry the idempotency key header; checkout posts the cart id', async () => {
    const { api, call, headers } = setup(json(200, {}), json(201, {}));
    await api.addToCart('c1', { product_id: 'p1', quantity: 2 }, 'web-key-123:add');
    expect(call(0)[0]).toBe('http://api.test/api/carts/c1/items');
    expect(headers(0)['idempotency-key']).toBe('web-key-123:add');
    expect(JSON.parse(call(0)[1].body as string)).toEqual({ product_id: 'p1', quantity: 2 });
    await api.checkout('c1', 'web-key-456');
    expect(call(1)[1].method).toBe('POST');
    expect(JSON.parse(call(1)[1].body as string)).toEqual({ cart_id: 'c1' });
  });

  it('approver calls send the bearer token and the exact amount', async () => {
    const { api, call, headers } = setup(
      json(200, { orders: [{ order_id: 'o1' }] }),
      json(200, {}),
    );
    expect(await api.listPending()).toEqual([{ order_id: 'o1' }]);
    expect(call(0)[0]).toBe('http://api.test/api/orders/pending?limit=50');
    expect(headers(0).authorization).toBe('Bearer tok-1');
    await api.approve('o1', { amount_minor: 125398, currency: 'USD' });
    expect(JSON.parse(call(1)[1].body as string)).toEqual({
      amount_minor: 125398,
      currency: 'USD',
    });
  });

  it('a 401 on an approver call gets a fresh token and retries once', async () => {
    const { api, tokens, headers, fetchImpl } = setup(
      json(401, { code: 'unauthorized', message: 'expired' }),
      json(200, { orders: [] }),
    );
    expect(await api.listPending()).toEqual([]);
    expect(tokens.invalidate).toHaveBeenCalledTimes(1);
    expect(headers(1).authorization).toBe('Bearer tok-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('a 401 on an open call is not retried', async () => {
    const { api, fetchImpl } = setup(json(401, { message: 'no' }));
    await expect(api.getCart('c1')).rejects.toBeInstanceOf(ApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('maps API errors to ApiError with status, code and message', async () => {
    const { api } = setup(
      json(409, { code: 'amount_mismatch', message: 'Approved amount $1.00 does not match' }),
      json(400, { message: ['quantity: too big'], error: 'Bad Request' }),
      new Response('gateway down', { status: 502 }),
    );
    await expect(api.approve('o1', { amount_minor: 100, currency: 'USD' })).rejects.toMatchObject({
      status: 409,
      code: 'amount_mismatch',
      message: 'Approved amount $1.00 does not match',
    });
    await expect(api.updateCartItem('c1', { product_id: 'p', quantity: 99 })).rejects.toMatchObject(
      {
        status: 400,
        code: 'bad_request',
        message: 'quantity: too big',
      },
    );
    await expect(api.getCart('c1')).rejects.toMatchObject({ status: 502, message: 'gateway down' });
  });
});
