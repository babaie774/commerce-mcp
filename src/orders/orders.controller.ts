import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  GoneException,
  Headers,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentAuth, Protected } from '../auth/scope.guard.js';
import { SCOPES } from '../auth/scopes.js';
import type { AuthInfo } from '../auth/token.service.js';
import {
  ApproveInput,
  CheckoutInput,
  GetOrderStatusInput,
  ListPendingInput,
  RejectInput,
} from './order.schemas.js';
import { OrderError, OrderService } from './order.service.js';

/**
 * REST view of orders. Checkout and status are what the agent can also do over MCP, with the
 * same scopes, and orders are bound to the token's `sub` like there.
 * approve / reject are for the human only: they need an access token with orders:approve,
 * which the agent client can never get. Every route has the per-token rate limit.
 */
@Controller('api/orders')
export class OrdersController {
  constructor(private readonly orders: OrderService) {}

  @Post()
  @HttpCode(201)
  @Protected(SCOPES.ordersWrite)
  checkout(
    @CurrentAuth() auth: AuthInfo,
    @Body() body: Record<string, unknown> | undefined,
    @Headers('idempotency-key') key?: string,
  ) {
    return run(() =>
      this.orders.checkout(
        parse(CheckoutInput, { ...body, idempotency_key: key ?? body?.idempotency_key }),
        auth.subject,
      ),
    );
  }

  /**
   * The approver's inbox: orders waiting for a human, with the exact locked total.
   * Same scope as approve: whoever can see the queue is whoever can decide it.
   * Declared before :orderId; Fastify also prefers static paths over parameters.
   */
  @Get('pending')
  @Protected(SCOPES.ordersApprove)
  async pending(@Query() query: Record<string, unknown>) {
    const orders = await this.orders.listPending(parse(ListPendingInput, query ?? {}));
    return { orders, count: orders.length };
  }

  @Get(':orderId')
  @Protected(SCOPES.ordersRead)
  get(@CurrentAuth() auth: AuthInfo, @Param('orderId') orderId: string) {
    return run(() => {
      const input = parse(GetOrderStatusInput, { order_id: orderId });
      // The approver's back office reads any order (it must show the total before approving).
      return auth.scopes.includes(SCOPES.ordersApprove)
        ? this.orders.statusForApprover(input)
        : this.orders.status(input, auth.subject);
    });
  }

  @Post(':orderId/approve')
  @HttpCode(200)
  @Protected(SCOPES.ordersApprove)
  approve(@Param('orderId') orderId: string, @Body() body: Record<string, unknown> | undefined) {
    return run(() => this.orders.approve(parse(ApproveInput, { ...body, order_id: orderId })));
  }

  @Post(':orderId/reject')
  @HttpCode(200)
  @Protected(SCOPES.ordersApprove)
  reject(@Param('orderId') orderId: string, @Body() body: Record<string, unknown> | undefined) {
    return run(() => this.orders.reject(parse(RejectInput, { ...body, order_id: orderId })));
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
    if (e instanceof HttpException || !(e instanceof OrderError)) throw e;
    const body = { code: e.code, message: e.message };
    switch (e.code) {
      case 'cart_not_found':
      case 'order_not_found':
        throw new NotFoundException(body);
      case 'order_pending':
      case 'idempotency_conflict':
      case 'not_pending':
      case 'amount_mismatch':
        throw new ConflictException(body);
      case 'approval_expired':
        throw new GoneException(body);
      default:
        throw new UnprocessableEntityException(body);
    }
  }
}
