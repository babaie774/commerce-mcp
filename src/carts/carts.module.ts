import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from '../catalog/product.entity.js';
import { CartService } from './cart.service.js';
import { CartsController } from './carts.controller.js';

@Module({
  imports: [TypeOrmModule.forFeature([Product])],
  controllers: [CartsController],
  providers: [CartService],
  exports: [CartService],
})
export class CartsModule {}
