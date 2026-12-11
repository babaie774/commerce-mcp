import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CartView } from '../carts/cart.schemas.js';
import { startHarness, type Harness } from '../test/mcp-harness.js';
import type { OrderView } from './order.schemas.js';

type Row = { id: string; sku: string; price_minor: number; stock_qty: number };

describe('Checkout with human approval (real MCP client, Postgres, Redis)', () => {
  let h: Harness;
  let ds: DataSource;
  let a: Row; // stock >= 10
  let b: Row; // another product with stock >= 10
  let keyN = 0;
  const key = () => `order-test-${process.pid}-${++keyN}`;
  let approver: Record<string, string>; // demo-approver token with orders:approve

  const call = async <T = OrderView>(name: string, args: Record<string, unknown>) => {
    const res = await h.client.callTool({ name, arguments: args });
    return {
      isError: Boolean(res.isError),
      data: res.structuredContent as T,
      text: (res.content as Array<{ text: string }>)[0].text,
    };
  };
  const cartWith = async (...lines: Array<[Row, number]>) => {
    const { data } = await call<CartView>('create_cart', {});
    for (const [p, quantity] of lines) {
      const r = await call<CartView>('add_to_cart', {
        cart_id: data.cart_id,
        sku: p.sku,
        quantity,
      });
      expect(r.isError, r.text).toBe(false);
    }
    return data.cart_id;
  };
  const checkout = (cartId: string, idempotency_key = key()) =>
    call('checkout', { cart_id: cartId, idempotency_key });
  const approve = (id: string, body: object, headers: Record<string, string> = approver) =>
    h.app.inject({ method: 'POST', url: `/api/orders/${id}/approve`, payload: body, headers });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const stockOf = async (p: Row) =>
    ((await ds.query('SELECT stock_qty FROM products WHERE id = $1', [p.id])) as Row[])[0]
      .stock_qty;
  const setStock = (p: Row, n: number) =>
    ds.query('UPDATE products SET stock_qty = $2 WHERE id = $1', [p.id, n]);

  beforeAll(async () => {
    h = await startHarness();
    approver = await h.approver();
    ds = h.app.get(DataSource);
    const rows = (await ds.query(
      `SELECT id, sku, price_minor, stock_qty FROM products WHERE stock_qty >= 10 ORDER BY sku DESC LIMIT 2`,
    )) as Row[];
    [a, b] = rows;
  });
  afterAll(async () => {
    // Put the catalog back the way the seed made it, for the other test files.
    for (const p of [a, b]) {
      await ds.query('UPDATE products SET stock_qty = $2, price_minor = $3 WHERE id = $1', [
        p.id,
        p.stock_qty,
        p.price_minor,
      ]);
    }
    await h.close();
  });

  it('offers checkout and get_order_status, but no tool that approves', async () => {
    const { tools } = await h.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get('checkout')?.annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: false,
    });
    expect(byName.get('get_order_status')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.some((t) => /approve|reject|confirm/.test(t.name))).toBe(false);
  });

  it('full flow: checkout locks the total, wrong amount is refused, exact amount confirms', async () => {
    const before = await stockOf(a);
    const cartId = await cartWith([a, 2], [b, 1]);
    const { data: order, text, isError } = await checkout(cartId);
    expect(isError).toBe(false);
    const total = a.price_minor * 2 + b.price_minor;
    expect(order).toMatchObject({ status: 'pending_approval', cart_id: cartId, decided_at: null });
    expect(order.total.amount_minor).toBe(total);
    expect(order.items).toHaveLength(2);
    expect(text).toMatch(/You cannot approve it yourself/);
    expect(await stockOf(a)).toBe(before); // nothing taken before approval

    const wrong = await approve(order.order_id, { amount_minor: total - 1, currency: 'USD' });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().code).toBe('amount_mismatch');
    expect((await call('get_order_status', { order_id: order.order_id })).data.status).toBe(
      'pending_approval',
    );

    const ok = await approve(order.order_id, { amount_minor: total, currency: 'usd' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'confirmed' });
    expect(await stockOf(a)).toBe(before - 2);

    const status = await call('get_order_status', { order_id: order.order_id });
    expect(status.data.status).toBe('confirmed');
    expect(status.data.decided_at).not.toBeNull();
    // the bought cart is gone
    expect((await call('get_cart', { cart_id: cartId })).isError).toBe(true);
    await setStock(a, a.stock_qty);
  });

  it('prices are locked at checkout: a later price change does not change the order', async () => {
    const cartId = await cartWith([b, 1]);
    const { data: order } = await checkout(cartId);
    await ds.query('UPDATE products SET price_minor = price_minor + 5000 WHERE id = $1', [b.id]);
    const res = await approve(order.order_id, { amount_minor: b.price_minor, currency: 'USD' });
    expect(res.json()).toMatchObject({
      status: 'confirmed',
      total: { amount_minor: b.price_minor },
    });
    await ds.query('UPDATE products SET price_minor = $2, stock_qty = $3 WHERE id = $1', [
      b.id,
      b.price_minor,
      b.stock_qty,
    ]);
  });

  it('checkout retries: same key = same order, other key while pending = clear error', async () => {
    const cartId = await cartWith([a, 1]);
    const k = key();
    const first = await checkout(cartId, k);
    const retry = await checkout(cartId, k);
    expect(retry.data.order_id).toBe(first.data.order_id);
    expect(retry.data.idempotent_replay).toBe(true);
    expect(retry.text).toMatch(/nothing changed/);

    const second = await checkout(cartId);
    expect(second.isError).toBe(true);
    expect(second.text).toContain(first.data.order_id);

    const otherCart = await cartWith([b, 1]);
    const reused = await checkout(otherCart, k);
    expect(reused.isError).toBe(true);
    expect(reused.text).toMatch(/different cart/);
  });

  it('refuses empty carts, carts with issues and unknown carts', async () => {
    const empty = await cartWith();
    expect((await checkout(empty)).text).toMatch(/cart is empty/);

    const cartId = await cartWith([a, 3]);
    await setStock(a, 2);
    try {
      const res = await checkout(cartId);
      expect(res.isError).toBe(true);
      expect(res.text).toContain(`${a.sku}: insufficient_stock`);
    } finally {
      await setStock(a, a.stock_qty);
    }

    const ghost = await checkout('99999999-9999-4999-8999-999999999999');
    expect(ghost.text).toMatch(/Cart not found/);
    const noKey = await call('checkout', { cart_id: cartId });
    expect(noKey.isError).toBe(true);
  });

  it('approve and reject need an orders:approve token; the agent cannot get one', async () => {
    const cartId = await cartWith([a, 1]);
    const { data: order } = await checkout(cartId);
    const body = { amount_minor: a.price_minor, currency: 'USD' };
    const none = await approve(order.order_id, body, {});
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toContain(
      `resource_metadata="${h.baseUrl}/.well-known/oauth-protected-resource/api"`,
    );
    const garbage = await approve(order.order_id, body, bearer('not.a.jwt'));
    expect(garbage.statusCode).toBe(401);
    expect(garbage.headers['www-authenticate']).toContain('error="invalid_token"');
    // The agent's own token (even for the right audience) has no orders:approve -> 403.
    const agentApi = await h.token({ clientId: 'demo-agent', resource: 'api' });
    const forbidden = await approve(order.order_id, body, bearer(agentApi));
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.headers['www-authenticate']).toContain('scope="orders:approve"');
    // The agent cannot even ask for the scope: the authorization server refuses it.
    await expect(
      h.token({ clientId: 'demo-agent', resource: 'api', scope: 'orders:approve' }),
    ).rejects.toThrow(/invalid_scope/);
    // An approver token minted for /mcp is the wrong audience for the REST API.
    const wrongAud = await h.token({ clientId: 'demo-approver', resource: 'mcp' });
    const aud = await approve(order.order_id, body, bearer(wrongAud));
    expect(aud.statusCode).toBe(401);
    expect(aud.headers['www-authenticate']).toContain('aud');
    const rej = await h.app.inject({
      method: 'POST',
      url: `/api/orders/${order.order_id}/reject`,
      payload: { reason: 'changed my mind' },
      headers: approver,
    });
    expect(rej.json()).toMatchObject({ status: 'rejected', failure_reason: 'changed my mind' });
    const late = await approve(order.order_id, body);
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe('not_pending');
    // after a rejection the cart can be checked out again
    expect((await checkout(cartId)).data.status).toBe('pending_approval');
  });

  it('expired approvals: status shows expired, approve answers 410, new checkout works', async () => {
    const cartId = await cartWith([a, 1]);
    const { data: order } = await checkout(cartId);
    await ds.query(
      `UPDATE orders SET approval_expires_at = now() - interval '1 second' WHERE id = $1`,
      [order.order_id],
    );
    const res = await approve(order.order_id, { amount_minor: a.price_minor, currency: 'USD' });
    expect(res.statusCode).toBe(410);
    const status = await call('get_order_status', { order_id: order.order_id });
    expect(status.data.status).toBe('expired');
    expect(status.text).toMatch(/new idempotency_key/);
    expect((await checkout(cartId)).data.status).toBe('pending_approval');
  });

  it('stock gone at approval time: order fails, no stock taken', async () => {
    const cartId = await cartWith([a, 2]);
    const { data: order } = await checkout(cartId);
    await setStock(a, 1);
    try {
      const res = await approve(order.order_id, {
        amount_minor: a.price_minor * 2,
        currency: 'USD',
      });
      expect(res.json()).toMatchObject({ status: 'failed' });
      expect(res.json().failure_reason).toContain(`${a.sku} (need 2, have 1)`);
      expect(await stockOf(a)).toBe(1);
    } finally {
      await setStock(a, a.stock_qty);
    }
  });

  it('10 parallel approvals of one order confirm it once and take stock once', async () => {
    const before = await stockOf(b);
    const cartId = await cartWith([b, 3]);
    const { data: order } = await checkout(cartId);
    const body = { amount_minor: b.price_minor * 3, currency: 'USD' };
    const res = await Promise.all(Array.from({ length: 10 }, () => approve(order.order_id, body)));
    const codes = res.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(9);
    expect(await stockOf(b)).toBe(before - 3);
    await setStock(b, b.stock_qty);
  });

  it('two orders racing for the last unit: one confirmed, one failed, stock never negative', async () => {
    const cart1 = await cartWith([a, 1], [b, 1]);
    const cart2 = await cartWith([b, 1], [a, 1]);
    const [o1, o2] = [(await checkout(cart1)).data, (await checkout(cart2)).data];
    await setStock(a, 1);
    try {
      const res = await Promise.all(
        [o1, o2].map((o) =>
          approve(o.order_id, { amount_minor: o.total.amount_minor, currency: 'USD' }),
        ),
      );
      expect(res.map((r) => r.json().status).sort()).toEqual(['confirmed', 'failed']);
      expect(await stockOf(a)).toBe(0);
    } finally {
      await setStock(a, a.stock_qty);
      await setStock(b, b.stock_qty);
    }
  });

  it('parallel checkouts: 20 with one key make 1 order; 10 with new keys make 1 order', async () => {
    const cartId = await cartWith([a, 1]);
    const k = key();
    const same = await Promise.all(Array.from({ length: 20 }, () => checkout(cartId, k)));
    expect(new Set(same.map((r) => r.data?.order_id)).size).toBe(1);
    expect(same.every((r) => !r.isError)).toBe(true);

    const cart2 = await cartWith([b, 1]);
    const many = await Promise.all(Array.from({ length: 10 }, () => checkout(cart2)));
    expect(many.filter((r) => !r.isError)).toHaveLength(1);
    expect(many.filter((r) => /waiting for approval/.test(r.text))).toHaveLength(9);
    const [{ n }] = (await ds.query('SELECT count(*)::int AS n FROM orders WHERE cart_id = $1', [
      cart2,
    ])) as Array<{ n: number }>;
    expect(n).toBe(1);
  });

  it('REST: checkout needs a key header, bad ids are 400, unknown orders 404', async () => {
    const cartId = await cartWith([a, 1]);
    const agent = await h.agentApi(); // same user (sub) as the MCP client that made the cart
    const noKey = await h.app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: { cart_id: cartId },
      headers: agent,
    });
    expect(noKey.statusCode).toBe(400);
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: { cart_id: cartId },
      headers: { ...agent, 'idempotency-key': key() },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().order_id;
    const read = (url: string) => h.app.inject({ method: 'GET', url, headers: agent });
    expect((await read(`/api/orders/${id}`)).json().status).toBe('pending_approval');
    expect((await read('/api/orders/nope')).statusCode).toBe(400);
    const ghost = await read('/api/orders/99999999-9999-4999-8999-999999999999');
    expect(ghost.statusCode).toBe(404);
    expect((await approve(id, { amount_minor: -5, currency: 'USD' })).statusCode).toBe(400);
  });
  describe('GET /api/orders/pending (the approver inbox)', () => {
    const pending = (headers: Record<string, string> = approver, query = '') =>
      h.app.inject({ method: 'GET', url: `/api/orders/pending${query}`, headers });

    it('needs an orders:approve token for the /api audience', async () => {
      const none = await pending({});
      expect(none.statusCode).toBe(401);
      expect(none.headers['www-authenticate']).toContain('oauth-protected-resource/api');
      const agentApi = await h.token({ clientId: 'demo-agent', resource: 'api' });
      const forbidden = await pending(bearer(agentApi));
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.json().code).toBe('insufficient_scope');
      // demo-approver also has orders:read, but reading the queue needs orders:approve.
      const readOnly = await h.token({
        clientId: 'demo-approver',
        resource: 'api',
        scope: 'orders:read',
      });
      expect((await pending(bearer(readOnly))).statusCode).toBe(403);
      const wrongAud = await h.token({ clientId: 'demo-approver', resource: 'mcp' });
      expect((await pending(bearer(wrongAud))).statusCode).toBe(401);
      expect((await pending()).statusCode).toBe(200);
    });

    it('lists only pending orders, oldest first, with locked lines and the exact total', async () => {
      // Start from an empty queue: earlier tests leave pending orders behind.
      await ds.query(
        `UPDATE orders SET status = 'expired', decided_at = now() WHERE status = 'pending_approval'`,
      );
      expect((await pending()).json()).toEqual({ orders: [], count: 0 });

      const first = (await checkout(await cartWith([a, 2], [b, 1]))).data;
      const second = (await checkout(await cartWith([b, 1]))).data;
      const decided = (await checkout(await cartWith([a, 1]))).data;
      await h.app.inject({
        method: 'POST',
        url: `/api/orders/${decided.order_id}/reject`,
        payload: {},
        headers: approver,
      });
      // Lazy expiry: an order past its deadline leaves the queue and is marked expired.
      const late = (await checkout(await cartWith([b, 2]))).data;
      await ds.query(
        `UPDATE orders SET approval_expires_at = now() - interval '1 second' WHERE id = $1`,
        [late.order_id],
      );

      const res = await pending();
      expect(res.statusCode).toBe(200);
      const body = res.json() as { orders: OrderView[]; count: number };
      expect(body.count).toBe(2);
      expect(body.orders.map((o) => o.order_id)).toEqual([first.order_id, second.order_id]);
      const [o] = body.orders;
      expect(o.status).toBe('pending_approval');
      expect(o.total.amount_minor).toBe(a.price_minor * 2 + b.price_minor);
      expect(o.items.map((i) => [i.sku, i.quantity]).sort()).toEqual(
        [
          [a.sku, 2],
          [b.sku, 1],
        ].sort(),
      );
      const [{ status }] = (await ds.query('SELECT status FROM orders WHERE id = $1', [
        late.order_id,
      ])) as Array<{ status: string }>;
      expect(status).toBe('expired');

      // What the human sees is exactly what approve accepts; then the order leaves the queue.
      const ok = await approve(o.order_id, {
        amount_minor: o.total.amount_minor,
        currency: o.total.currency,
      });
      expect(ok.json().status).toBe('confirmed');
      expect((await pending()).json().orders.map((x: OrderView) => x.order_id)).toEqual([
        second.order_id,
      ]);
      expect((await pending(approver, '?limit=1')).json().count).toBe(1);
      await setStock(a, a.stock_qty);
      await setStock(b, b.stock_qty);
    });

    it('validates limit', async () => {
      for (const q of ['?limit=0', '?limit=51', '?limit=abc', '?limit=2.5']) {
        expect((await pending(approver, q)).statusCode, q).toBe(400);
      }
      expect((await pending(approver, '?limit=50')).statusCode).toBe(200);
    });
  });
});
