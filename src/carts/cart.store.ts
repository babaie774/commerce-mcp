import { createHash, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';

/**
 * Redis storage for carts. All writes are Lua scripts, so each one is atomic:
 * two agents (or one agent retrying) can never interleave a read and a write.
 *
 * Every cart has an owner: the `sub` of the access token that created it. Each script checks
 * the owner in the same step as the write, and a cart of someone else looks exactly like a
 * cart that does not exist (no way to learn that a cart id is real).
 *
 * Keys (the {cartId} hash tag keeps one cart's keys in the same Redis Cluster slot):
 *   <prefix>cart:{id}:meta                hash   owner, created_at, updated_at
 *   <prefix>cart:{id}:items               hash   product_id -> quantity
 *   <prefix>cart:{id}:idem:<key>          string request fingerprint (add_to_cart retries)
 *   <prefix>idem:create_cart:<owner>:<k>  string cart id (create_cart retries; owner is hashed)
 */

export interface StoreLimits {
  ttlSeconds: number;
  maxQtyPerLine: number;
  maxLines: number;
}

export interface RawCart {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresInMs: number;
  items: Map<string, number>; // product_id -> quantity, in insertion order is not guaranteed
}

export type AddResult =
  | { status: 'ok'; quantity: number; replay: boolean }
  | { status: 'no_cart' }
  | { status: 'qty_limit'; current: number; max: number }
  | { status: 'line_limit' }
  | { status: 'idem_mismatch' };

export type SetResult =
  { status: 'ok'; quantity: number } | { status: 'no_cart' } | { status: 'line_limit' };

// KEYS[1]=idem key, KEYS[2]=meta. ARGV: cartId(new), now, ttl, owner
const CREATE_LUA = `
local existing = redis.call('GET', KEYS[1])
if existing then return {'replay', existing} end
redis.call('HSET', KEYS[2], 'owner', ARGV[4], 'created_at', ARGV[2], 'updated_at', ARGV[2])
redis.call('EXPIRE', KEYS[2], ARGV[3])
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
return {'new', ARGV[1]}
`;

// KEYS[1]=meta, KEYS[2]=items, KEYS[3]=idem key (optional)
// ARGV: product_id, qty, max_qty, max_lines, ttl, now, fingerprint, owner
// A missing cart and a cart of another owner give the same answer.
const ADD_LUA = `
if redis.call('HGET', KEYS[1], 'owner') ~= ARGV[8] then return {'no_cart'} end
local idem = KEYS[3]
if idem then
  local prev = redis.call('GET', idem)
  if prev then
    if prev == ARGV[7] then
      return {'replay', redis.call('HGET', KEYS[2], ARGV[1]) or '0'}
    end
    return {'idem_mismatch'}
  end
end
local cur = tonumber(redis.call('HGET', KEYS[2], ARGV[1]) or '0')
local new = cur + tonumber(ARGV[2])
if new > tonumber(ARGV[3]) then return {'qty_limit', tostring(cur)} end
if cur == 0 and redis.call('HLEN', KEYS[2]) >= tonumber(ARGV[4]) then return {'line_limit'} end
redis.call('HSET', KEYS[2], ARGV[1], new)
redis.call('HSET', KEYS[1], 'updated_at', ARGV[6])
redis.call('EXPIRE', KEYS[1], ARGV[5])
redis.call('EXPIRE', KEYS[2], ARGV[5])
if idem then redis.call('SET', idem, ARGV[7], 'EX', ARGV[5]) end
return {'ok', tostring(new)}
`;

// KEYS[1]=meta, KEYS[2]=items. ARGV: product_id, qty (0 = remove), max_lines, ttl, now, owner
const SET_LUA = `
if redis.call('HGET', KEYS[1], 'owner') ~= ARGV[6] then return {'no_cart'} end
local qty = tonumber(ARGV[2])
if qty == 0 then
  redis.call('HDEL', KEYS[2], ARGV[1])
else
  local exists = redis.call('HEXISTS', KEYS[2], ARGV[1])
  if exists == 0 and redis.call('HLEN', KEYS[2]) >= tonumber(ARGV[3]) then return {'line_limit'} end
  redis.call('HSET', KEYS[2], ARGV[1], qty)
end
redis.call('HSET', KEYS[1], 'updated_at', ARGV[5])
redis.call('EXPIRE', KEYS[1], ARGV[4])
if redis.call('EXISTS', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[4]) end
return {'ok', tostring(qty)}
`;

type Reply = [string, string?];

export class CartStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
    private readonly limits: StoreLimits,
  ) {}

  private metaKey = (id: string) => `${this.prefix}cart:{${id}}:meta`;
  private itemsKey = (id: string) => `${this.prefix}cart:{${id}}:items`;
  private idemKey = (id: string, key: string) => `${this.prefix}cart:{${id}}:idem:${key}`;

  /**
   * Creates a cart for `owner`. With an idempotency key, a retry returns the same cart id.
   * Keys are per owner: two users who pick the same key get two carts.
   */
  async create(owner: string, idempotencyKey?: string): Promise<{ id: string; replay: boolean }> {
    const id = randomUUID();
    const now = new Date().toISOString();
    if (!idempotencyKey) {
      await this.redis
        .multi()
        .hset(this.metaKey(id), 'owner', owner, 'created_at', now, 'updated_at', now)
        .expire(this.metaKey(id), this.limits.ttlSeconds)
        .exec();
      return { id, replay: false };
    }
    const [status, cartId] = (await this.redis.eval(
      CREATE_LUA,
      2,
      `${this.prefix}idem:create_cart:${ownerTag(owner)}:${idempotencyKey}`,
      this.metaKey(id),
      id,
      now,
      this.limits.ttlSeconds,
      owner,
    )) as Reply;
    return { id: cartId!, replay: status === 'replay' };
  }

  /**
   * Adds quantity to a line. `stock` caps the line together with maxQtyPerLine.
   * The check and the write happen in one script, so parallel adds cannot oversell the cap.
   */
  async add(
    owner: string,
    cartId: string,
    productId: string,
    qty: number,
    stock: number,
    idempotencyKey?: string,
  ): Promise<AddResult> {
    const max = Math.min(stock, this.limits.maxQtyPerLine);
    const keys = [this.metaKey(cartId), this.itemsKey(cartId)];
    if (idempotencyKey) keys.push(this.idemKey(cartId, idempotencyKey));
    const [status, value] = (await this.redis.eval(
      ADD_LUA,
      keys.length,
      ...keys,
      productId,
      qty,
      max,
      this.limits.maxLines,
      this.limits.ttlSeconds,
      new Date().toISOString(),
      `${productId}:${qty}`,
      owner,
    )) as Reply;
    switch (status) {
      case 'ok':
        return { status: 'ok', quantity: Number(value), replay: false };
      case 'replay':
        return { status: 'ok', quantity: Number(value), replay: true };
      case 'qty_limit':
        return { status: 'qty_limit', current: Number(value), max };
      case 'line_limit':
      case 'no_cart':
      case 'idem_mismatch':
        return { status };
      default:
        throw new Error(`Unexpected cart script reply: ${status}`);
    }
  }

  /** Sets a line to an exact quantity (0 removes it). Setting is idempotent by nature. */
  async set(owner: string, cartId: string, productId: string, qty: number): Promise<SetResult> {
    const [status, value] = (await this.redis.eval(
      SET_LUA,
      2,
      this.metaKey(cartId),
      this.itemsKey(cartId),
      productId,
      qty,
      this.limits.maxLines,
      this.limits.ttlSeconds,
      new Date().toISOString(),
      owner,
    )) as Reply;
    if (status === 'ok') return { status: 'ok', quantity: Number(value) };
    if (status === 'no_cart' || status === 'line_limit') return { status };
    throw new Error(`Unexpected cart script reply: ${status}`);
  }

  /** Deletes a cart (after a confirmed order). Idempotency keys expire on their own. */
  async delete(cartId: string): Promise<void> {
    await this.redis.del(this.metaKey(cartId), this.itemsKey(cartId));
  }

  /** The cart, or null if it does not exist, expired, or belongs to another owner. */
  async get(owner: string, cartId: string): Promise<RawCart | null> {
    const res = await this.redis
      .multi()
      .hgetall(this.metaKey(cartId))
      .hgetall(this.itemsKey(cartId))
      .pttl(this.metaKey(cartId))
      .exec();
    if (!res) return null;
    const [[e1, meta], [e2, items], [e3, pttl]] = res as [
      [Error | null, Record<string, string>],
      [Error | null, Record<string, string>],
      [Error | null, number],
    ];
    if (e1 || e2 || e3) throw e1 ?? e2 ?? e3;
    if (!meta.created_at || meta.owner !== owner) return null;
    return {
      id: cartId,
      createdAt: meta.created_at,
      updatedAt: meta.updated_at,
      expiresInMs: pttl,
      items: new Map(Object.entries(items).map(([k, v]) => [k, Number(v)])),
    };
  }
}

/** The owner (token sub) can hold any characters, so keys use a short hash of it. */
const ownerTag = (owner: string) =>
  createHash('sha256').update(owner).digest('base64url').slice(0, 22);
