import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import { ENV, Env } from '../config/env.js';
import { REDIS } from '../redis/redis.module.js';
import { sha256 } from './dev-clients.js';
import type { AuthInfo } from './token.service.js';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window ends (at least 1). Sent as Retry-After on 429. */
  retryAfterSeconds: number;
}

/**
 * Fixed window counter in Redis: one key per caller and window, INCR on every request.
 * INCR and PEXPIREAT go in one MULTI, so a key never lives without an expiry, and the
 * expiry is the same absolute time for every request in the window (safe to repeat).
 * Any replica sees the same counter, so the limit holds behind a load balancer.
 */
export class FixedWindowLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
    private readonly opts: { max: number; windowSeconds: number },
    private readonly now: () => number = Date.now,
  ) {}

  async hit(id: string): Promise<RateLimitResult> {
    const windowMs = this.opts.windowSeconds * 1000;
    const t = this.now();
    const start = Math.floor(t / windowMs) * windowMs;
    const end = start + windowMs;
    // Hash the id: it comes from the token (client id, sub) and may hold any characters.
    const key = `${this.prefix}ratelimit:${sha256(id).toString('base64url')}:${start}`;
    const res = await this.redis
      .multi()
      .incr(key)
      // 1 s of slack, so a small clock difference between app and Redis does not reset early.
      .pexpireat(key, end + 1000)
      .exec();
    if (!res) throw new Error('rate limit: Redis transaction was aborted');
    const [[err, count]] = res as Array<[Error | null, number]>;
    if (err) throw err;
    return {
      allowed: count <= this.opts.max,
      limit: this.opts.max,
      remaining: Math.max(0, this.opts.max - count),
      retryAfterSeconds: Math.max(1, Math.ceil((end - t) / 1000)),
    };
  }
}

/** One budget per token owner (client + user) and per resource (/mcp or /api). */
@Injectable()
export class RateLimitService {
  private readonly limiter: FixedWindowLimiter;

  constructor(@Inject(REDIS) redis: Redis, @Inject(ENV) env: Env) {
    this.limiter = new FixedWindowLimiter(redis, env.REDIS_KEY_PREFIX, {
      max: env.RATE_LIMIT_MAX,
      windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
    });
  }

  hit(auth: AuthInfo): Promise<RateLimitResult> {
    // Keyed by who the token is for, not by the token string: a client with client
    // credentials can get a new token at any time, and that must not reset its budget.
    return this.limiter.hit(`${auth.resource.href} ${auth.clientId} ${auth.subject}`);
  }
}

export const rateLimitMessage = (r: RateLimitResult) =>
  `Rate limit reached (${r.limit} requests per window). Try again in ${r.retryAfterSeconds} s.`;

/**
 * REST rate limit. Runs after ScopeGuard, which puts the checked token on req.auth.
 * Routes without a token (no @RequireScope) are not limited here.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly limits: RateLimitService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const http = ctx.switchToHttp();
    const req = http.getRequest<FastifyRequest & { auth?: AuthInfo }>();
    if (!req.auth) return true;
    const r = await this.limits.hit(req.auth);
    if (r.allowed) return true;
    http.getResponse<FastifyReply>().header('retry-after', String(r.retryAfterSeconds));
    throw new HttpException(
      { code: 'rate_limited', message: rateLimitMessage(r) },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
