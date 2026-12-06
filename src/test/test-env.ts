import { loadEnv } from '../config/env.js';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://commerce:commerce@localhost:5432/commerce_test';

export const testEnv = () =>
  loadEnv({ ...process.env, NODE_ENV: 'test', DATABASE_URL: TEST_DATABASE_URL, PORT: '0' });
