import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_REDIS_URL } from '../test/test-env.js';
import { FixedWindowLimiter } from './rate-limit.js';

const PREFIX = `test:rl:${process.pid}:`;
// Fake times are in the future: a key whose expiry time is already past is deleted at once.
const at = (hour: number, sec: number, ms = 0) => Date.UTC(2030, 0, 1, hour, 0, sec, ms);

describe('FixedWindowLimiter (real Redis, fake clock)', () => {
  let redis: Redis;
  let now: number;
  const limiter = (max: number, windowSeconds = 60) =>
    new FixedWindowLimiter(redis, PREFIX, { max, windowSeconds }, () => now);

  beforeAll(() => {
    redis = new Redis(TEST_REDIS_URL);
  });
  afterAll(async () => {
    const keys = await redis.keys(`${PREFIX}*`);
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  it('allows max requests per window, then refuses with the seconds left in the window', async () => {
    now = at(10, 15); // 15 s into a 60 s window
    const rl = limiter(3);
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await rl.hit('client-1 user-1'));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0, 0]);
    expect(results[3]).toMatchObject({ limit: 3, retryAfterSeconds: 45 });
  });

  it('a new window starts a new count', async () => {
    now = at(11, 59, 500);
    const rl = limiter(1);
    expect((await rl.hit('client-2')).allowed).toBe(true);
    const refused = await rl.hit('client-2');
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(1); // 0.5 s left, rounded up
    now += 1000; // next window
    expect((await rl.hit('client-2')).allowed).toBe(true);
  });

  it('each caller has its own budget', async () => {
    now = at(12, 0);
    const rl = limiter(1);
    expect((await rl.hit('user-a')).allowed).toBe(true);
    expect((await rl.hit('user-a')).allowed).toBe(false);
    expect((await rl.hit('user-b')).allowed).toBe(true);
  });

  it('parallel requests never pass the limit (INCR is atomic)', async () => {
    now = at(13, 0);
    const rl = limiter(7);
    const results = await Promise.all(Array.from({ length: 50 }, () => rl.hit('burst')));
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
  });

  it('a counter key expires at the end of its window (plus 1 s of slack)', async () => {
    now = at(15, 20); // 40 s left in the window
    await limiter(5).hit('ttl-check');
    const keys = await redis.keys(`${PREFIX}ratelimit:*:${at(15, 0)}`);
    expect(keys).toHaveLength(1);
    const expireAt = await redis.pexpiretime(keys[0]);
    expect(expireAt).toBe(at(15, 0) + 60_000 + 1000);
  });

  it('keys hold a hash of the caller, not the raw subject', async () => {
    now = at(14, 0);
    await limiter(5).hit('client {weird} user:with spaces');
    const keys = await redis.keys(`${PREFIX}ratelimit:*`);
    expect(keys.some((k) => k.includes('weird'))).toBe(false);
  });
});
