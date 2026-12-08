import { Module } from '@nestjs/common';
import { CartsModule } from '../carts/carts.module.js';
import { ApproverGuard } from './approver.guard.js';
import { OrderService } from './order.service.js';
import { OrdersController } from './orders.controller.js';

@Module({
  imports: [CartsModule],
  controllers: [OrdersController],
  providers: [OrderService, ApproverGuard],
  exports: [OrderService],
})
export class OrdersModule {}
