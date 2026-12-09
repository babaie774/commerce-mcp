import { DynamicModule, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { CartsModule } from './carts/carts.module.js';
import { ENV, Env } from './config/env.js';
import { dataSourceOptions } from './database/data-source.js';
import { HealthController } from './health/health.controller.js';
import { McpModule } from './mcp/mcp.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { RedisModule } from './redis/redis.module.js';

@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        TypeOrmModule.forRoot(dataSourceOptions(env.DATABASE_URL)),
        RedisModule,
        AuthModule.forRoot(env),
        CatalogModule,
        CartsModule,
        OrdersModule,
        McpModule,
      ],
      providers: [{ provide: ENV, useValue: env }],
      exports: [ENV],
      controllers: [HealthController],
    };
  }
}
