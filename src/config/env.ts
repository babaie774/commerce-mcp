import { z } from 'zod';

/** Defaults for local runs only. Production refuses the built-in dev authorization server. */
export const DEV_AGENT_SECRET = 'dev-agent-secret-change-me';
export const DEV_APPROVER_SECRET = 'dev-approver-secret-change-me';

const EnvSchema = z
  .object({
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
    /** How long a human has to approve a checkout. After this the order expires. */
    CHECKOUT_APPROVAL_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
    /** Public URL of this server. Token audiences and OAuth metadata are built from it. */
    PUBLIC_BASE_URL: z
      .url()
      .default('http://localhost:3000')
      .transform((u) => u.replace(/\/+$/, '')),
    /**
     * dev: this app also runs a small OAuth 2.1 authorization server (local runs, tests, demos).
     * external: tokens come from a real identity provider (Auth0, Keycloak, Entra ...).
     */
    AUTH_MODE: z.enum(['dev', 'external']).default('dev'),
    OAUTH_ISSUER: z.url().optional(),
    OAUTH_JWKS_URL: z.url().optional(),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(600),
    /** Secrets of the two pre-registered dev clients (dev mode only). */
    DEV_AGENT_CLIENT_SECRET: z.string().min(16).default(DEV_AGENT_SECRET),
    DEV_APPROVER_CLIENT_SECRET: z.string().min(16).default(DEV_APPROVER_SECRET),
    /** Comma-separated redirect URIs for the dev public client (authorization code + PKCE). */
    DEV_WEB_REDIRECT_URIS: z.string().default('http://localhost:3001/callback'),
    /**
     * Rate limit per token owner (client + user) on POST /mcp and the REST cart and order routes:
     * at most RATE_LIMIT_MAX requests in each fixed window of RATE_LIMIT_WINDOW_SECONDS.
     */
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1_000_000).default(300),
    RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  })
  .refine((e) => e.NODE_ENV !== 'production' || e.AUTH_MODE === 'external', {
    path: ['AUTH_MODE'],
    message: 'use AUTH_MODE=external with a real identity provider in production',
  })
  .refine((e) => e.AUTH_MODE !== 'external' || (e.OAUTH_ISSUER && e.OAUTH_JWKS_URL), {
    path: ['OAUTH_ISSUER'],
    message: 'AUTH_MODE=external needs OAUTH_ISSUER and OAUTH_JWKS_URL',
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
