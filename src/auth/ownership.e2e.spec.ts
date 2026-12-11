import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CartView } from '../carts/cart.schemas.js';
import type { OrderView } from '../orders/order.schemas.js';
import { startHarness, type Harness } from '../test/mcp-harness.js';

type Row = { id: string; sku: string; price_minor: number; stock_qty: number };

/**
 * Carts and orders belong to the `sub` of the token that created them.
 * User A and user B use the same client and scopes; only the subject differs.
 */
describe('Carts and orders are bound to the token user (MCP and REST)', () => {
  let h: Harness;
  let a: Client; // user-a over MCP
  let b: Client; // user-b over MCP
  let apiA: Record<string, string>;
  let apiB: Record<string, string>;
  let product: Row;
  let keyN = 0;
  const key = () => `owner-test-${process.pid}-${++keyN}`;
  const GHOST = '99999999-9999-4999-8999-999999999999';

  const call = async <T>(c: Client, name: string, args: Record<string, unknown>) => {
    const res = await c.callTool({ name, arguments: args });
    return {
      isError: Boolean(res.isError),
      data: res.structuredContent as T,
      text: (res.content as Array<{ text: string }>)[0].text,
    };
  };
  const cartOfA = async () => {
    const { data } = await call<CartView>(a, 'create_cart', {});
    const add = await call<CartView>(a, 'add_to_cart', { cart_id: data.cart_id, sku: product.sku });
    expect(add.isError, add.text).toBe(false);
    return data.cart_id;
  };
  const rest = (method: 'GET' | 'POST', url: string, headers: object, payload?: object) =>
    h.app.inject({ method, url, headers: { ...headers }, payload });

  beforeAll(async () => {
    h = await startHarness();
    a = await h.connectWithToken(await h.userToken('user-a', 'mcp'));
    b = await h.connectWithToken(await h.userToken('user-b', 'mcp'));
    apiA = { authorization: `Bearer ${await h.userToken('user-a', 'api')}` };
    apiB = { authorization: `Bearer ${await h.userToken('user-b', 'api')}` };
    const ds = h.app.get(DataSource);
    [product] = (await ds.query(
      `SELECT id, sku, price_minor, stock_qty FROM products WHERE stock_qty >= 10 ORDER BY sku LIMIT 1`,
    )) as Row[];
  });
  afterAll(async () => {
    await h.close();
  });

  it("MCP: B cannot read or change A's cart; the error is the same as for a missing cart", async () => {
    const cartId = await cartOfA();
    const missing = await call(b, 'get_cart', { cart_id: GHOST });
    const read = await call(b, 'get_cart', { cart_id: cartId });
    expect(read.isError).toBe(true);
    expect(read.text).toBe(missing.text.replace(GHOST, cartId));

    const add = await call(b, 'add_to_cart', { cart_id: cartId, sku: product.sku, quantity: 2 });
    expect(add.isError).toBe(true);
    expect(add.text).toMatch(/Cart not found or expired/);
    const upd = await call(b, 'update_cart_item', {
      cart_id: cartId,
      sku: product.sku,
      quantity: 0,
    });
    expect(upd.isError).toBe(true);
    expect(upd.text).toMatch(/Cart not found or expired/);
    const co = await call(b, 'checkout', { cart_id: cartId, idempotency_key: key() });
    expect(co.isError).toBe(true);
    expect(co.text).toMatch(/Cart not found or expired/);

    // A's cart is unchanged and has no order.
    const mine = await call<CartView>(a, 'get_cart', { cart_id: cartId });
    expect(mine.data.item_count).toBe(1);
  });

  it("MCP: B cannot read A's order, and cannot replay A's checkout with A's key", async () => {
    const cartId = await cartOfA();
    const k = key();
    const order = await call<OrderView>(a, 'checkout', { cart_id: cartId, idempotency_key: k });
    expect(order.isError, order.text).toBe(false);
    const id = order.data.order_id;

    const missing = await call(b, 'get_order_status', { order_id: GHOST });
    const read = await call(b, 'get_order_status', { order_id: id });
    expect(read.isError).toBe(true);
    expect(read.text).toBe(missing.text.replace(GHOST, id));
    // Same cart id + same key: before Day 6 this returned A's order as a "replay".
    const replay = await call(b, 'checkout', { cart_id: cartId, idempotency_key: k });
    expect(replay.isError).toBe(true);
    expect(replay.text).toMatch(/Cart not found or expired/);

    expect((await call<OrderView>(a, 'get_order_status', { order_id: id })).data.status).toBe(
      'pending_approval',
    );
  });

  it('idempotency keys are per user: the same key from two users makes two carts', async () => {
    const k = key();
    const fromA = await call<CartView>(a, 'create_cart', { idempotency_key: k });
    const fromB = await call<CartView>(b, 'create_cart', { idempotency_key: k });
    expect(fromB.data.cart_id).not.toBe(fromA.data.cart_id);
    expect(fromB.data.idempotent_replay).toBe(false);
  });

  it("REST: B cannot check out or read A's order; the approver can read any order", async () => {
    const cartId = await cartOfA();
    const stolen = await rest(
      'POST',
      '/api/orders',
      { ...apiB, 'idempotency-key': key() },
      {
        cart_id: cartId,
      },
    );
    expect(stolen.statusCode).toBe(404);
    expect(stolen.json().code).toBe('cart_not_found');

    const created = await rest(
      'POST',
      '/api/orders',
      { ...apiA, 'idempotency-key': key() },
      {
        cart_id: cartId,
      },
    );
    expect(created.statusCode).toBe(201);
    const id = created.json().order_id;

    const ghost = await rest('GET', `/api/orders/${GHOST}`, apiB);
    const read = await rest('GET', `/api/orders/${id}`, apiB);
    expect(read.statusCode).toBe(404);
    expect(read.json().code).toBe(ghost.json().code);
    expect((await rest('GET', `/api/orders/${id}`, apiA)).statusCode).toBe(200);
    // The store's back office must show the total before a human approves it.
    const byApprover = await rest('GET', `/api/orders/${id}`, await h.approver());
    expect(byApprover.statusCode).toBe(200);
    expect(byApprover.json().total.amount_minor).toBe(product.price_minor);
    // Without a token the order routes answer 401.
    expect((await rest('GET', `/api/orders/${id}`, {})).statusCode).toBe(401);
    expect((await rest('POST', '/api/orders', {}, { cart_id: cartId })).statusCode).toBe(401);
  });

  it('the same user can use a cart over MCP and REST (owner = sub, not the client)', async () => {
    const cartId = await cartOfA();
    const res = await rest('GET', `/api/carts/${cartId}`, apiA);
    expect(res.statusCode).toBe(200);
    expect(res.json().item_count).toBe(1);
  });
});
