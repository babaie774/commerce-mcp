import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.url().default('postgres://commerce:commerce@localhost:5432/commerce'),
  SEARCH_MAX_LIMIT: z.coerce.number().int().min(1).max(100).default(20),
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
