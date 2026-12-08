import { Module } from '@nestjs/common';
import { CartsModule } from '../carts/carts.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { McpController } from './mcp.controller.js';
import { McpServerFactory } from './mcp-server.factory.js';

@Module({
  imports: [CatalogModule, CartsModule, OrdersModule],
  controllers: [McpController],
  providers: [McpServerFactory],
})
export class McpModule {}
