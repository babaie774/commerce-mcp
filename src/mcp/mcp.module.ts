import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { McpController } from './mcp.controller.js';
import { McpServerFactory } from './mcp-server.factory.js';

@Module({
  imports: [CatalogModule],
  controllers: [McpController],
  providers: [McpServerFactory],
})
export class McpModule {}
