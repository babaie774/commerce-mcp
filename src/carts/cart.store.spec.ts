import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_REDIS_URL } from '../test/test-env.js';
import { CartStore } from './cart.store.js';

const PREFIX = `test:store:${process.pid}:`;
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333';
const U = 'user-a'; // owner = sub of the access token
const OTHER = 'user-b';

describe('CartStore (real Redis, Lua scripts)', () => {
  let redis: Redis;
  let store: CartStore;

  beforeAll(() => {
    redis = new Redis(TEST_REDIS_URL);
    store = new CartStore(redis, PREFIX, { ttlSeconds: 600, maxQtyPerLine: 10, maxLines: 2 });
  });
  afterAll(async () => {
    const keys = await redis.keys(`${PREFIX}*`);
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  it('creates an empty cart with a TTL', async () => {
    const { id, replay } = await store.create(U);
    expect(replay).toBe(false);
    const cart = await store.get(U, id);
    expect(cart?.items.size).toBe(0);
    expect(cart!.expiresInMs).toBeGreaterThan(590_000);
    expect(cart!.expiresInMs).toBeLessThanOrEqual(600_000);
  });

  it('returns null for an unknown cart and refuses writes to it', async () => {
    const ghost = '99999999-9999-4999-8999-999999999999';
    expect(await store.get(U, ghost)).toBeNull();
    expect(await store.add(U, ghost, P1, 1, 5)).toEqual({ status: 'no_cart' });
    expect(await store.set(U, ghost, P1, 1)).toEqual({ status: 'no_cart' });
    // and it did not create keys for the ghost cart
    expect(await redis.exists(`${PREFIX}cart:{${ghost}}:items`)).toBe(0);
  });

  it('a cart of another owner looks like a cart that does not exist', async () => {
    const { id } = await store.create(U);
    await store.add(U, id, P1, 1, 5);
    expect(await store.get(OTHER, id)).toBeNull();
    expect(await store.add(OTHER, id, P1, 1, 5)).toEqual({ status: 'no_cart' });
    expect(await store.set(OTHER, id, P1, 0)).toEqual({ status: 'no_cart' });
    // nothing changed for the real owner
    expect((await store.get(U, id))!.items.get(P1)).toBe(1);
  });

  it('create_cart idempotency keys are per owner', async () => {
    const a = await store.create(U, 'shared-key-0001');
    const b = await store.create(OTHER, 'shared-key-0001');
    expect(b.id).not.toBe(a.id);
    expect(b.replay).toBe(false);
    expect(await store.get(OTHER, a.id)).toBeNull();
  });

  it('create_cart with the same idempotency key returns the same cart', async () => {
    const a = await store.create(U, 'create-key-0001');
    const b = await store.create(U, 'create-key-0001');
    expect(b).toEqual({ id: a.id, replay: true });
    const c = await store.create(U, 'create-key-0002');
    expect(c.id).not.toBe(a.id);
  });

  it('adds quantities and enforces min(stock, maxQtyPerLine)', async () => {
    const { id } = await store.create(U);
    expect(await store.add(U, id, P1, 2, 3)).toEqual({ status: 'ok', quantity: 2, replay: false });
    expect(await store.add(U, id, P1, 2, 3)).toEqual({ status: 'qty_limit', current: 2, max: 3 });
    expect(await store.add(U, id, P1, 1, 3)).toMatchObject({ status: 'ok', quantity: 3 });
    // stock 50 but line cap 10
    expect(await store.add(U, id, P2, 11, 50)).toEqual({
      status: 'qty_limit',
      current: 0,
      max: 10,
    });
  });

  it('enforces the max number of lines, but still allows adding to an existing line', async () => {
    const { id } = await store.create(U);
    await store.add(U, id, P1, 1, 5);
    await store.add(U, id, P2, 1, 5);
    expect(await store.add(U, id, P3, 1, 5)).toEqual({ status: 'line_limit' });
    expect(await store.add(U, id, P1, 1, 5)).toMatchObject({ status: 'ok', quantity: 2 });
    expect(await store.set(U, id, P3, 1)).toEqual({ status: 'line_limit' });
  });

  it('an add retried with the same idempotency key is applied once', async () => {
    const { id } = await store.create(U);
    const first = await store.add(U, id, P1, 2, 9, 'add-key-0001');
    const retry = await store.add(U, id, P1, 2, 9, 'add-key-0001');
    expect(first).toEqual({ status: 'ok', quantity: 2, replay: false });
    expect(retry).toEqual({ status: 'ok', quantity: 2, replay: true });
    expect((await store.get(U, id))!.items.get(P1)).toBe(2);
  });

  it('rejects the same idempotency key with different arguments', async () => {
    const { id } = await store.create(U);
    await store.add(U, id, P1, 1, 9, 'add-key-0002');
    expect(await store.add(U, id, P1, 3, 9, 'add-key-0002')).toEqual({ status: 'idem_mismatch' });
    expect(await store.add(U, id, P2, 1, 9, 'add-key-0002')).toEqual({ status: 'idem_mismatch' });
  });

  it('a failed add does not burn the idempotency key', async () => {
    const { id } = await store.create(U);
    expect((await store.add(U, id, P1, 5, 2, 'add-key-0003')).status).toBe('qty_limit');
    // stock came back: the same key can now succeed
    expect(await store.add(U, id, P1, 5, 9, 'add-key-0003')).toMatchObject({ status: 'ok' });
  });

  it('50 parallel adds never go over the stock limit (atomic check + write)', async () => {
    const { id } = await store.create(U);
    const results = await Promise.all(Array.from({ length: 50 }, () => store.add(U, id, P1, 1, 7)));
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(7);
    expect(results.filter((r) => r.status === 'qty_limit')).toHaveLength(43);
    expect((await store.get(U, id))!.items.get(P1)).toBe(7);
  });

  it('20 parallel retries with one idempotency key add the item once', async () => {
    const { id } = await store.create(U);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => store.add(U, id, P1, 3, 9, 'add-key-burst')),
    );
    expect(results.filter((r) => r.status === 'ok' && !r.replay)).toHaveLength(1);
    expect((await store.get(U, id))!.items.get(P1)).toBe(3);
  });

  it('set changes a line, 0 removes it, and writes refresh the TTL', async () => {
    const { id } = await store.create(U);
    await store.add(U, id, P1, 4, 9);
    await redis.expire(`${PREFIX}cart:{${id}}:meta`, 30);
    expect(await store.set(U, id, P1, 1)).toEqual({ status: 'ok', quantity: 1 });
    expect((await store.get(U, id))!.expiresInMs).toBeGreaterThan(590_000);
    expect(await store.set(U, id, P1, 0)).toEqual({ status: 'ok', quantity: 0 });
    expect((await store.get(U, id))!.items.size).toBe(0);
  });

  it('an idle cart expires', async () => {
    const short = new CartStore(redis, PREFIX, { ttlSeconds: 1, maxQtyPerLine: 10, maxLines: 5 });
    const { id } = await short.create(U);
    await short.add(U, id, P1, 1, 5);
    await new Promise((r) => setTimeout(r, 1_200));
    expect(await short.get(U, id)).toBeNull();
    expect(await redis.exists(`${PREFIX}cart:{${id}}:items`)).toBe(0);
  });
});
