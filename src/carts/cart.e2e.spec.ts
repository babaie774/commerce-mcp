import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REDIS } from '../redis/redis.module.js';
import { startHarness, type Harness } from '../test/mcp-harness.js';
import { TEST_REDIS_PREFIX } from '../test/test-env.js';
import type { CartView } from './cart.schemas.js';

type Row = { id: string; sku: string; price_minor: number; stock_qty: number };

describe('Cart tools over MCP (real client, Postgres, Redis)', () => {
  let h: Harness;
  let lowStock: Row; // stock 1-3
  let plenty: Row; // stock >= 10
  let soldOut: Row; // stock 0

  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await h.client.callTool({ name, arguments: args });
    return {
      isError: Boolean(res.isError),
      cart: res.structuredContent as CartView,
      text: (res.content as Array<{ text: string }>)[0].text,
    };
  };
  const newCart = async () => (await call('create_cart', {})).cart.cart_id;

  beforeAll(async () => {
    h = await startHarness();
    const ds = h.app.get(DataSource);
    const pick = async (where: string) =>
      (
        await ds.query(
          `SELECT id, sku, price_minor, stock_qty FROM products WHERE ${where} ORDER BY sku LIMIT 1`,
        )
      )[0] as Row;
    lowStock = await pick('stock_qty BETWEEN 1 AND 3');
    plenty = await pick('stock_qty >= 10');
    soldOut = await pick('stock_qty = 0');
  });
  afterAll(async () => {
    await h.close();
  });

  it('lists the cart tools with correct hints', async () => {
    const { tools } = await h.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const n of ['create_cart', 'add_to_cart', 'update_cart_item', 'get_cart']) {
      expect(byName.get(n)?.outputSchema?.type).toBe('object');
    }
    expect(byName.get('get_cart')!.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('add_to_cart')!.annotations?.readOnlyHint).toBe(false);
    expect(byName.get('add_to_cart')!.annotations?.destructiveHint).toBe(false);
    expect(byName.get('update_cart_item')!.annotations?.idempotentHint).toBe(true);
  });

  it('search -> create_cart -> add_to_cart -> get_cart with correct totals', async () => {
    const cartId = await newCart();
    await call('add_to_cart', { cart_id: cartId, sku: plenty.sku, quantity: 2 });
    const added = await call('add_to_cart', { cart_id: cartId, product_id: lowStock.id });
    expect(added.isError).toBe(false);

    const { cart, text } = await call('get_cart', { cart_id: cartId });
    expect(cart.item_count).toBe(3);
    expect(cart.subtotal.amount_minor).toBe(plenty.price_minor * 2 + lowStock.price_minor);
    expect(cart.items.map((l) => l.sku)).toEqual([lowStock.sku, plenty.sku].sort());
    expect(cart.has_issues).toBe(false);
    expect(Date.parse(cart.expires_at)).toBeGreaterThan(Date.now());
    expect(text).toContain(cart.subtotal.display);
  });

  it('retrying add_to_cart with the same idempotency_key adds once', async () => {
    const cartId = await newCart();
    const args = { cart_id: cartId, sku: plenty.sku, quantity: 1, idempotency_key: 'retry-0001' };
    const first = await call('add_to_cart', args);
    const retry = await call('add_to_cart', args);
    expect(first.cart.idempotent_replay).toBe(false);
    expect(retry.cart.idempotent_replay).toBe(true);
    expect(retry.cart.item_count).toBe(1);
    expect(retry.text).toMatch(/nothing changed/);
  });

  it('create_cart with an idempotency_key returns the same cart', async () => {
    const a = await call('create_cart', { idempotency_key: 'cart-key-0001' });
    const b = await call('create_cart', { idempotency_key: 'cart-key-0001' });
    expect(b.cart.cart_id).toBe(a.cart.cart_id);
    expect(b.cart.idempotent_replay).toBe(true);
  });

  it('stock rules come back as tool errors the model can read', async () => {
    const cartId = await newCart();
    const out = await call('add_to_cart', { cart_id: cartId, sku: soldOut.sku });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/out of stock/);

    const tooMany = await call('add_to_cart', {
      cart_id: cartId,
      sku: lowStock.sku,
      quantity: lowStock.stock_qty + 1,
    });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain(`limit for this item is ${lowStock.stock_qty}`);
  });

  it('update_cart_item sets and removes lines', async () => {
    const cartId = await newCart();
    await call('add_to_cart', { cart_id: cartId, sku: plenty.sku, quantity: 1 });
    const set = await call('update_cart_item', { cart_id: cartId, sku: plenty.sku, quantity: 4 });
    expect(set.cart.items[0].quantity).toBe(4);
    const removed = await call('update_cart_item', {
      cart_id: cartId,
      sku: plenty.sku,
      quantity: 0,
    });
    expect(removed.cart.items).toHaveLength(0);
    expect(removed.cart.subtotal.amount_minor).toBe(0);
    const tooHigh = await call('update_cart_item', {
      cart_id: cartId,
      sku: lowStock.sku,
      quantity: 9,
    });
    expect(tooHigh.isError).toBe(true);
  });

  it('get_cart flags lines that cannot be bought: stock dropped, product removed', async () => {
    const cartId = await newCart();
    await call('add_to_cart', { cart_id: cartId, sku: plenty.sku, quantity: 2 });
    // Another buyer takes the stock, and a product leaves the catalog.
    const ds = h.app.get(DataSource);
    const redis = h.app.get<symbol, Redis>(REDIS);
    const gone = '00000000-0000-4000-8000-000000000000';
    await redis.hset(`${TEST_REDIS_PREFIX}cart:{${cartId}}:items`, gone, 1);
    await ds.query('UPDATE products SET stock_qty = 1 WHERE id = $1', [plenty.id]);
    try {
      const { cart, text } = await call('get_cart', { cart_id: cartId });
      expect(cart.has_issues).toBe(true);
      const bySku = cart.items.find((l) => l.sku === plenty.sku)!;
      expect(bySku).toMatchObject({ issue: 'insufficient_stock', available_qty: 1 });
      const removed = cart.items.at(-1)!;
      expect(removed).toMatchObject({
        product_id: gone,
        issue: 'product_removed',
        line_total: null,
      });
      expect(cart.subtotal.amount_minor).toBe(plenty.price_minor * 2);
      expect(text).toMatch(/insufficient stock, available 1/);
      // the agent can clean out the removed product by id
      const cleaned = await call('update_cart_item', {
        cart_id: cartId,
        product_id: gone,
        quantity: 0,
      });
      expect(cleaned.cart.items).toHaveLength(1);
    } finally {
      await ds.query('UPDATE products SET stock_qty = $2 WHERE id = $1', [
        plenty.id,
        plenty.stock_qty,
      ]);
    }
  });

  it('unknown cart, missing product and bad input are tool errors', async () => {
    const ghost = await call('get_cart', { cart_id: '99999999-9999-4999-8999-999999999999' });
    expect(ghost.isError).toBe(true);
    expect(ghost.text).toMatch(/Cart not found or expired/);

    const cartId = await newCart();
    const missing = await call('add_to_cart', { cart_id: cartId, sku: 'JW-XXX-9999' });
    expect(missing.text).toMatch(/Product not found/);

    const both = await call('add_to_cart', {
      cart_id: cartId,
      sku: plenty.sku,
      product_id: plenty.id,
    });
    expect(both.text).toMatch(/exactly one of product_id or sku/);

    const badKey = await call('add_to_cart', {
      cart_id: cartId,
      sku: plenty.sku,
      idempotency_key: 'short',
    });
    expect(badKey.isError).toBe(true);
  });
});
