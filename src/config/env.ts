import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.url().default('postgres://commerce:commerce@localhost:5432/commerce'),
  SEARCH_MAX_LIMIT: z.coerce.number().int().min(1).max(100).default(20),
  REDIS_URL: z.url().default('redis://localhost:6379'),
  /** Every key this app writes starts with this, so one Redis can host several apps or test runs. */
  REDIS_KEY_PREFIX: z.string().min(1).max(40).default('cmcp:'),
  /** Idle carts expire. Every write pushes the expiry forward again. */
  CART_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(30 * 86400)
    .default(86400),
  CART_MAX_QTY_PER_LINE: z.coerce.number().int().min(1).max(100).default(10),
  CART_MAX_LINES: z.coerce.number().int().min(1).max(100).default(20),
});

export type Env = z.infer<typeof EnvSchema>;

/** Reads and validates env once. Fails fast on bad config instead of failing on the first request. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${issues}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
