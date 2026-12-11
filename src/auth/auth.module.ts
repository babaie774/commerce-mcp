import { DynamicModule, Module } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { DevAuthController } from './dev-auth.controller.js';
import { DevAuthService } from './dev-auth.service.js';
import { ProtectedResourceController } from './protected-resource.controller.js';
import { RateLimitGuard, RateLimitService } from './rate-limit.js';
import { ScopeGuard } from './scope.guard.js';
import { TokenService } from './token.service.js';

@Module({})
export class AuthModule {
  static forRoot(env: Env): DynamicModule {
    const dev = env.AUTH_MODE === 'dev';
    return {
      module: AuthModule,
      global: true,
      controllers: [ProtectedResourceController, ...(dev ? [DevAuthController] : [])],
      providers: [
        TokenService,
        ScopeGuard,
        RateLimitService,
        RateLimitGuard,
        ...(dev ? [DevAuthService] : []),
      ],
      exports: [
        TokenService,
        ScopeGuard,
        RateLimitService,
        RateLimitGuard,
        ...(dev ? [DevAuthService] : []),
      ],
    };
  }
}
