import { Module } from '@nestjs/common';
import { CartsModule } from '../carts/carts.module.js';
import { OrderService } from './order.service.js';
import { OrdersController } from './orders.controller.js';

@Module({
  imports: [CartsModule],
  controllers: [OrdersController],
  providers: [OrderService],
  exports: [OrderService],
})
export class OrdersModule {}
