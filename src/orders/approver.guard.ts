import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { ENV, Env } from '../config/env.js';

/**
 * Protects the human approval endpoints with a secret the MCP agent never sees.
 * The agent can create an order but cannot approve it. Day 4 (OAuth) replaces this
 * with a scope that agent tokens do not get.
 */
@Injectable()
export class ApproverGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(@Inject(ENV) env: Env) {
    this.expected = sha256(env.APPROVER_API_KEY);
  }

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    // Compare fixed-length hashes in constant time, so response time leaks nothing about the key.
    if (!token || !timingSafeEqual(sha256(token), this.expected)) {
      throw new UnauthorizedException({ code: 'unauthorized', message: 'Approver key required.' });
    }
    return true;
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();
