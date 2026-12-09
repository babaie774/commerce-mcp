import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { authenticate, challenge } from './bearer.js';
import type { Scope } from './scopes.js';
import { TokenService, type AuthInfo } from './token.service.js';

const SCOPE_KEY = 'requiredScope';
export const RequireScope = (scope: Scope) => SetMetadata(SCOPE_KEY, scope);

/**
 * Bearer auth for the REST API (audience = PUBLIC_BASE_URL/api). Used on routes marked
 * with @RequireScope. Answers 401 with a WWW-Authenticate challenge, or 403 insufficient_scope.
 */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(
    private readonly tokens: TokenService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.get<Scope | undefined>(SCOPE_KEY, ctx.getHandler());
    if (!scope) return true;
    const http = ctx.switchToHttp();
    const req = http.getRequest<FastifyRequest & { auth?: AuthInfo }>();
    const reply = http.getResponse<FastifyReply>();
    const resource = this.tokens.resources.api;
    const result = await authenticate(req, this.tokens, resource);
    if (!result.ok) {
      reply.header('www-authenticate', result.wwwAuthenticate);
      throw new UnauthorizedException({ code: 'unauthorized', message: result.message });
    }
    if (!result.auth.scopes.includes(scope)) {
      reply.header('www-authenticate', challenge(resource, { error: 'insufficient_scope', scope }));
      throw new ForbiddenException({
        code: 'insufficient_scope',
        message: `Needs scope ${scope}.`,
      });
    }
    req.auth = result.auth;
    return true;
  }
}
