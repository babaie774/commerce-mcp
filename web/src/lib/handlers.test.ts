import { describe, expect, it, vi } from 'vitest';
import { addToCart, checkout, decide, updateCart } from './handlers';
import { ApiError, type StoreApi } from './store-api';

const CART = '11111111-1111-4111-8111-111111111111';
const NEW_CART = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const ORDER = '44444444-4444-4444-8444-444444444444';
const KEY = 'web-0b5c2a4e-click';

function fakeApi(over: Partial<Record<keyof StoreApi, unknown>> = {}) {
  return {
    createCart: vi.fn(async () => ({ cart_id: NEW_CART })),
    addToCart: vi.fn(async (cartId: string) => ({ cart_id: cartId, item_count: 1 })),
    updateCartItem: vi.fn(async (cartId: string) => ({ cart_id: cartId })),
    checkout: vi.fn(async () => ({ order_id: ORDER, status: 'pending_approval' })),
    approve: vi.fn(async () => ({ order_id: ORDER, status: 'confirmed' })),
    reject: vi.fn(async () => ({ order_id: ORDER, status: 'rejected' })),
    ...over,
  } as unknown as StoreApi & Record<string, ReturnType<typeof vi.fn>>;
}

const notFound = new ApiError(404, 'cart_not_found', 'Cart not found');

describe('addToCart', () => {
  it('adds to the cart in the cookie, with a key derived from the click', async () => {
    const api = fakeApi();
    const r = await addToCart(api, CART, { product_id: PRODUCT, idempotency_key: KEY });
    expect(r).toMatchObject({ status: 200, cartId: CART });
    expect(api.addToCart).toHaveBeenCalledWith(
      CART,
      { product_id: PRODUCT, quantity: 1 },
      `${KEY}:add`,
    );
    expect(api.createCart).not.toHaveBeenCalled();
  });

  it('creates a cart when there is no cookie, or the cart is gone', async () => {
    for (const cookie of [undefined, 'not-a-uuid', CART]) {
      const api = fakeApi(
        cookie === CART
          ? {
              addToCart: vi
                .fn()
                .mockRejectedValueOnce(notFound)
                .mockResolvedValueOnce({ cart_id: NEW_CART }),
            }
          : {},
      );
      const r = await addToCart(api, cookie, {
        product_id: PRODUCT,
        quantity: 2,
        idempotency_key: KEY,
      });
      expect(r, String(cookie)).toMatchObject({ status: 200, cartId: NEW_CART });
      expect(api.createCart).toHaveBeenCalledWith(`${KEY}:cart`);
    }
  });

  it('validates the body before calling the API', async () => {
    const api = fakeApi();
    for (const body of [
      undefined,
      { product_id: 'x', idempotency_key: KEY },
      { product_id: PRODUCT, idempotency_key: 'short' },
      { product_id: PRODUCT, idempotency_key: KEY, quantity: 11 },
      { product_id: PRODUCT, idempotency_key: 'has spaces in it' },
    ]) {
      expect((await addToCart(api, CART, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(api.addToCart).not.toHaveBeenCalled();
  });

  it('passes API errors through (e.g. over the stock limit)', async () => {
    const api = fakeApi({
      addToCart: vi.fn().mockRejectedValue(new ApiError(422, 'insufficient_stock', 'Only 2 left')),
    });
    expect(await addToCart(api, CART, { product_id: PRODUCT, idempotency_key: KEY })).toEqual({
      status: 422,
      body: { code: 'insufficient_stock', message: 'Only 2 left' },
    });
  });
});

describe('updateCart and checkout', () => {
  it('need a cart cookie', async () => {
    const api = fakeApi();
    expect(await updateCart(api, undefined, { product_id: PRODUCT, quantity: 0 })).toMatchObject({
      status: 404,
      cartId: null,
    });
    expect((await checkout(api, undefined, { idempotency_key: KEY })).status).toBe(404);
  });

  it('a cart that is gone clears the cookie', async () => {
    const api = fakeApi({ updateCartItem: vi.fn().mockRejectedValue(notFound) });
    expect(await updateCart(api, CART, { product_id: PRODUCT, quantity: 1 })).toMatchObject({
      status: 404,
      cartId: null,
    });
  });

  it('checkout sends the key and answers 201 with the pending order', async () => {
    const api = fakeApi();
    const r = await checkout(api, CART, { idempotency_key: KEY });
    expect(r).toMatchObject({ status: 201, body: { status: 'pending_approval' } });
    expect(api.checkout).toHaveBeenCalledWith(CART, KEY);
    expect((await checkout(api, CART, {})).status).toBe(400);
  });
});

describe('decide (approvals page)', () => {
  it('approves with the exact amount the human saw', async () => {
    const api = fakeApi();
    const r = await decide(api, ORDER, {
      decision: 'approve',
      amount_minor: 125398,
      currency: 'usd',
    });
    expect(r.status).toBe(200);
    expect(api.approve).toHaveBeenCalledWith(ORDER, { amount_minor: 125398, currency: 'USD' });
  });

  it('rejects with an optional reason', async () => {
    const api = fakeApi();
    await decide(api, ORDER, { decision: 'reject', reason: 'not this one' });
    expect(api.reject).toHaveBeenCalledWith(ORDER, 'not this one');
  });

  it('refuses a bad order id, a missing amount and unknown decisions', async () => {
    const api = fakeApi();
    expect((await decide(api, '../admin', { decision: 'reject' })).status).toBe(400);
    expect((await decide(api, ORDER, { decision: 'approve', currency: 'USD' })).status).toBe(400);
    expect(
      (await decide(api, ORDER, { decision: 'approve', amount_minor: 1.5, currency: 'USD' }))
        .status,
    ).toBe(400);
    expect((await decide(api, ORDER, { decision: 'cancel' })).status).toBe(400);
    expect(api.approve).not.toHaveBeenCalled();
    expect(api.reject).not.toHaveBeenCalled();
  });

  it('shows the API refusal when the amount does not match', async () => {
    const api = fakeApi({
      approve: vi.fn().mockRejectedValue(new ApiError(409, 'amount_mismatch', 'does not match')),
    });
    const r = await decide(api, ORDER, { decision: 'approve', amount_minor: 1, currency: 'USD' });
    expect(r).toEqual({
      status: 409,
      body: { code: 'amount_mismatch', message: 'does not match' },
    });
  });
});
