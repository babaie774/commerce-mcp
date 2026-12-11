import { loadEnv } from '../config/env.js';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://commerce:commerce@localhost:5432/commerce_test';

/** Redis db 15 and a per-process key prefix, so tests never touch dev data or each other. */
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';
export const TEST_REDIS_PREFIX = `test:${process.pid}:`;

export const testEnv = (overrides: Record<string, string> = {}) =>
  loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    REDIS_KEY_PREFIX: TEST_REDIS_PREFIX,
    PORT: '0',
    // Tests make many calls with one token. The rate limit test sets its own small limit.
    RATE_LIMIT_MAX: '100000',
    ...overrides,
  });
