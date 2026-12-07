import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Patch,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  AddToCartInput,
  CreateCartInput,
  GetCartInput,
  UpdateCartItemInput,
} from './cart.schemas.js';
import { CartError, CartService } from './cart.service.js';

/**
 * REST view of carts for the demo store. The Idempotency-Key header works like
 * the MCP idempotency_key argument.
 */
@Controller('api/carts')
export class CartsController {
  constructor(private readonly carts: CartService) {}

  @Post()
  @HttpCode(201)
  create(@Headers('idempotency-key') key?: string) {
    return run(() => this.carts.create(parse(CreateCartInput, { idempotency_key: key })));
  }

  @Get(':cartId')
  get(@Param('cartId') cartId: string) {
    return run(() => this.carts.get(parse(GetCartInput, { cart_id: cartId })));
  }

  @Post(':cartId/items')
  @HttpCode(200)
  add(
    @Param('cartId') cartId: string,
    @Body() body: Record<string, unknown> | undefined,
    @Headers('idempotency-key') key?: string,
  ) {
    return run(() =>
      this.carts.add(
        parse(AddToCartInput, {
          ...body,
          cart_id: cartId,
          idempotency_key: key ?? body?.idempotency_key,
        }),
      ),
    );
  }

  @Patch(':cartId/items')
  update(@Param('cartId') cartId: string, @Body() body: Record<string, unknown> | undefined) {
    return run(() => this.carts.update(parse(UpdateCartItemInput, { ...body, cart_id: cartId })));
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException(z.prettifyError(parsed.error));
  return parsed.data;
}

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpException || !(e instanceof CartError)) throw e;
    const body = { code: e.code, message: e.message };
    if (e.code === 'cart_not_found' || e.code === 'product_not_found')
      throw new NotFoundException(body);
    if (e.code === 'idempotency_conflict') throw new ConflictException(body);
    throw new UnprocessableEntityException(body);
  }
}
