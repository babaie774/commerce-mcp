import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { authenticate, challenge } from './bearer.js';
import { RateLimitGuard } from './rate-limit.js';
import type { Scope } from './scopes.js';
import { TokenService, type AuthInfo } from './token.service.js';

const SCOPE_KEY = 'requiredScope';
export const RequireScope = (scope: Scope) => SetMetadata(SCOPE_KEY, scope);

/** Bearer token with this scope (audience /api), then the per-token rate limit. */
export const Protected = (scope: Scope) =>
  applyDecorators(RequireScope(scope), UseGuards(ScopeGuard, RateLimitGuard));

/** The checked access token of a @Protected route. Its `subject` owns carts and orders. */
export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const auth = ctx.switchToHttp().getRequest<{ auth?: AuthInfo }>().auth;
  // Fail loudly: a route that reads the owner but has no guard would be open to everyone.
  if (!auth) throw new Error('CurrentAuth used on a route without @Protected');
  return auth;
});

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
