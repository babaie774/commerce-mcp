import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryRunner } from 'typeorm';
import { CartError, CartService } from '../carts/cart.service.js';
import type { CartView } from '../carts/cart.schemas.js';
import { formatMoney } from '../catalog/money.js';
import { ENV, Env } from '../config/env.js';
import {
  ApproveInput,
  CheckoutInput,
  GetOrderStatusInput,
  OrderStatus,
  OrderView,
  ListPendingInput,
  RejectInput,
} from './order.schemas.js';

/** An order rule was broken. The message is safe to show to the model or the approver. */
export class OrderError extends Error {
  constructor(
    readonly code:
      | 'cart_not_found'
      | 'cart_empty'
      | 'cart_has_issues'
      | 'order_not_found'
      | 'order_pending'
      | 'idempotency_conflict'
      | 'not_pending'
      | 'approval_expired'
      | 'amount_mismatch',
    message: string,
  ) {
    super(message);
  }
}

interface OrderRow {
  id: string;
  cart_id: string;
  status: OrderStatus;
  total_minor: number;
  currency: string;
  idempotency_key: string;
  approval_expires_at: Date;
  decided_at: Date | null;
  failure_reason: string | null;
  created_at: Date;
}

interface ItemRow {
  product_id: string;
  sku: string;
  name: string;
  quantity: number;
  unit_price_minor: number;
}

const ORDER_COLS = `id, cart_id, status, total_minor, currency, idempotency_key,
  approval_expires_at, decided_at, failure_reason, created_at`;

/**
 * Checkout with human approval.
 *
 * 1. checkout (agent): prices the cart one last time and saves an order with the exact
 *    lines and total, status pending_approval. No stock moves yet.
 * 2. approve (human, separate secret): must send the same total to the cent. In one
 *    Postgres transaction we lock the order and the products, check stock, take the stock
 *    and confirm. Parallel approvals of one order, or two orders fighting for the last
 *    unit, cannot oversell.
 * 3. reject, or nothing happens and the order expires (checked lazily on every read).
 *
 * Every order has an owner: the `sub` of the token that made the checkout. Only that user
 * can read it (or replay its checkout). For anyone else it is "not found". The approver
 * (orders:approve) is the store's back office and can read and decide any order.
 */
@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly carts: CartService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async checkout(input: CheckoutInput, owner: string): Promise<OrderView> {
    const replay = await this.findReplay(input, owner);
    if (replay) return replay;

    const cart = await this.loadCart(input.cart_id, owner);
    if (cart.items.length === 0) {
      throw new OrderError('cart_empty', 'The cart is empty. Add items before checkout.');
    }
    if (cart.has_issues) {
      const bad = cart.items
        .filter((l) => l.issue)
        .map((l) => `${l.sku ?? l.product_id}: ${l.issue}`);
      throw new OrderError(
        'cart_has_issues',
        `Fix the cart before checkout (${bad.join(', ')}). Use get_cart and update_cart_item.`,
      );
    }

    // A pending order that timed out must not block a new checkout of the same cart.
    await this.ds.query(
      `UPDATE orders SET status = 'expired', decided_at = now()
        WHERE cart_id = $1 AND status = 'pending_approval' AND approval_expires_at <= now()`,
      [input.cart_id],
    );

    const qr = this.ds.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    let orderId: string;
    try {
      const [row] = (await qr.query(
        `INSERT INTO orders
           (cart_id, owner_sub, total_minor, currency, idempotency_key, approval_expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
         RETURNING id`,
        [
          input.cart_id,
          owner,
          cart.subtotal.amount_minor,
          cart.subtotal.currency,
          input.idempotency_key,
          this.env.CHECKOUT_APPROVAL_TTL_SECONDS,
        ],
      )) as Array<{ id: string }>;
      orderId = row.id;
      const params: unknown[] = [orderId];
      const values = cart.items.map((l, i) => {
        params.push(l.product_id, l.sku, l.name, l.quantity, l.unit_price!.amount_minor);
        const b = i * 5;
        return `($1, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`;
      });
      await qr.query(
        `INSERT INTO order_items (order_id, product_id, sku, name, quantity, unit_price_minor)
         VALUES ${values.join(', ')}`,
        params,
      );
      await qr.commitTransaction();
    } catch (e) {
      await qr.rollbackTransaction();
      const constraint = (e as { constraint?: string }).constraint;
      if (
        constraint === 'orders_owner_idempotency_key_uq' ||
        constraint === 'orders_one_pending_per_cart_uq'
      ) {
        // A parallel retry with the same key may have won the race. Postgres can report either
        // unique index for that case (it depends on the order the indexes are checked), so look
        // for our key first and answer like a replay.
        const again = await this.findReplay(input, owner);
        if (again) return again;
      }
      if (constraint === 'orders_one_pending_per_cart_uq') {
        const [pending] = (await this.ds.query(
          `SELECT id FROM orders WHERE cart_id = $1 AND status = 'pending_approval'`,
          [input.cart_id],
        )) as Array<{ id: string }>;
        throw new OrderError(
          'order_pending',
          `This cart already has an order waiting for approval: ${pending?.id}. ` +
            'Use get_order_status instead of a new checkout.',
        );
      }
      throw e;
    } finally {
      await qr.release();
    }
    this.logger.log(
      JSON.stringify({
        event: 'order_created',
        order_id: orderId,
        total: cart.subtotal.amount_minor,
      }),
    );
    return this.view(orderId, false, owner);
  }

  /** The order, if `owner` made it. Anyone else gets order_not_found. */
  async status(input: GetOrderStatusInput, owner: string): Promise<OrderView> {
    return this.refreshAndView(input.order_id, owner);
  }

  /** Back office (orders:approve): the approver must see any order before deciding it. */
  async statusForApprover(input: GetOrderStatusInput): Promise<OrderView> {
    return this.refreshAndView(input.order_id, undefined);
  }

  private async refreshAndView(orderId: string, owner: string | undefined): Promise<OrderView> {
    await this.ds.query(
      `UPDATE orders SET status = 'expired', decided_at = now()
        WHERE id = $1 AND status = 'pending_approval' AND approval_expires_at <= now()`,
      [orderId],
    );
    return this.view(orderId, false, owner);
  }

  /**
   * Orders waiting for a human, oldest first (the one closest to expiring on top).
   * Expired ones are marked first, so the approver never sees an order they can no longer approve.
   * Two queries for the whole page (orders, then all their lines), not one per order.
   */
  async listPending(input: ListPendingInput): Promise<OrderView[]> {
    await this.ds.query(
      `UPDATE orders SET status = 'expired', decided_at = now()
        WHERE status = 'pending_approval' AND approval_expires_at <= now()`,
    );
    const rows = (await this.ds.query(
      `SELECT ${ORDER_COLS} FROM orders
        WHERE status = 'pending_approval'
        ORDER BY created_at, id
        LIMIT $1`,
      [input.limit],
    )) as OrderRow[];
    if (rows.length === 0) return [];
    const items = (await this.ds.query(
      `SELECT order_id, product_id, sku, name, quantity, unit_price_minor
         FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY sku`,
      [rows.map((r) => r.id)],
    )) as Array<ItemRow & { order_id: string }>;
    const byOrder = new Map<string, ItemRow[]>();
    for (const i of items) byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), i]);
    return rows.map((o) => toView(o, byOrder.get(o.id) ?? [], false));
  }

  async approve(input: ApproveInput): Promise<OrderView> {
    let cartId = '';
    await this.decide(input.order_id, async (qr, order) => {
      if (order.total_minor !== input.amount_minor || order.currency !== input.currency) {
        throw new OrderError(
          'amount_mismatch',
          `Approved amount ${formatMoney(input.amount_minor, input.currency)} does not match the order total ` +
            `${formatMoney(order.total_minor, order.currency)}. Nothing was approved.`,
        );
      }
      const items = (await qr.query(
        `SELECT product_id, sku, quantity FROM order_items WHERE order_id = $1`,
        [order.id],
      )) as Array<Pick<ItemRow, 'product_id' | 'sku' | 'quantity'>>;
      // Lock product rows in a fixed order (by id), so two approvals that share
      // products always lock in the same order and cannot deadlock.
      const stock = (await qr.query(
        `SELECT id, stock_qty FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [items.map((i) => i.product_id)],
      )) as Array<{ id: string; stock_qty: number }>;
      const have = new Map(stock.map((s) => [s.id, s.stock_qty]));
      const short = items.filter((i) => (have.get(i.product_id) ?? 0) < i.quantity);
      if (short.length) {
        const reason =
          'out_of_stock: ' +
          short
            .map((i) => `${i.sku} (need ${i.quantity}, have ${have.get(i.product_id) ?? 0})`)
            .join(', ');
        await qr.query(
          `UPDATE orders SET status = 'failed', decided_at = now(), failure_reason = $2 WHERE id = $1`,
          [order.id, reason],
        );
        return;
      }
      for (const i of items) {
        await qr.query(`UPDATE products SET stock_qty = stock_qty - $2 WHERE id = $1`, [
          i.product_id,
          i.quantity,
        ]);
      }
      await qr.query(`UPDATE orders SET status = 'confirmed', decided_at = now() WHERE id = $1`, [
        order.id,
      ]);
      cartId = order.cart_id;
    });
    if (cartId) {
      // The cart is bought. Removing it is best effort: if Redis fails, the TTL cleans up.
      await this.carts.remove(cartId).catch((e: Error) => this.logger.warn(e.message));
    }
    return this.view(input.order_id, false);
  }

  async reject(input: RejectInput): Promise<OrderView> {
    await this.decide(input.order_id, async (qr, order) => {
      await qr.query(
        `UPDATE orders SET status = 'rejected', decided_at = now(), failure_reason = $2 WHERE id = $1`,
        [order.id, input.reason ?? 'rejected by approver'],
      );
    });
    return this.view(input.order_id, false);
  }

  /** Locks a pending order, expires it if it is too late, else runs `fn` in the same transaction. */
  private async decide(
    orderId: string,
    fn: (qr: QueryRunner, order: OrderRow) => Promise<void>,
  ): Promise<void> {
    const qr = this.ds.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      // Expiry uses the database clock, so app servers with a skewed clock agree.
      const [order] = (await qr.query(
        `SELECT ${ORDER_COLS}, approval_expires_at <= now() AS is_expired
           FROM orders WHERE id = $1 FOR UPDATE`,
        [orderId],
      )) as Array<OrderRow & { is_expired: boolean }>;
      if (!order) throw notFound(orderId);
      if (order.status !== 'pending_approval') {
        throw new OrderError('not_pending', `Order ${orderId} is already ${order.status}.`);
      }
      if (order.is_expired) {
        await qr.query(`UPDATE orders SET status = 'expired', decided_at = now() WHERE id = $1`, [
          orderId,
        ]);
        await qr.commitTransaction();
        throw new OrderError('approval_expired', `Order ${orderId} expired before approval.`);
      }
      await fn(qr, order);
      await qr.commitTransaction();
    } catch (e) {
      if (qr.isTransactionActive) await qr.rollbackTransaction();
      throw e;
    } finally {
      await qr.release();
    }
  }

  private async findReplay(input: CheckoutInput, owner: string): Promise<OrderView | null> {
    // Keys are per owner: another user's order with the same key is invisible here.
    const [row] = (await this.ds.query(
      `SELECT id, cart_id FROM orders WHERE owner_sub = $1 AND idempotency_key = $2`,
      [owner, input.idempotency_key],
    )) as Array<{ id: string; cart_id: string }>;
    if (!row) return null;
    if (row.cart_id !== input.cart_id) {
      throw new OrderError(
        'idempotency_conflict',
        'This idempotency_key was already used for a checkout of a different cart. Use a new key.',
      );
    }
    return this.view(row.id, true, owner);
  }

  private async loadCart(cartId: string, owner: string): Promise<CartView> {
    try {
      return await this.carts.get({ cart_id: cartId }, owner);
    } catch (e) {
      if (e instanceof CartError) throw new OrderError('cart_not_found', e.message);
      throw e;
    }
  }

  /** `owner` undefined = no owner check (back office, or right after our own insert). */
  private async view(orderId: string, replay: boolean, owner?: string): Promise<OrderView> {
    const [o] = (await this.ds.query(
      owner === undefined
        ? `SELECT ${ORDER_COLS} FROM orders WHERE id = $1`
        : `SELECT ${ORDER_COLS} FROM orders WHERE id = $1 AND owner_sub = $2`,
      owner === undefined ? [orderId] : [orderId, owner],
    )) as OrderRow[];
    // Not found and "someone else's" give the same answer: no way to probe order ids.
    if (!o) throw notFound(orderId);
    const items = (await this.ds.query(
      `SELECT product_id, sku, name, quantity, unit_price_minor
         FROM order_items WHERE order_id = $1 ORDER BY sku`,
      [orderId],
    )) as ItemRow[];
    return toView(o, items, replay);
  }
}

function toView(o: OrderRow, items: ItemRow[], replay: boolean): OrderView {
  const money = (minor: number) => ({
    amount_minor: minor,
    currency: o.currency,
    display: formatMoney(minor, o.currency),
  });
  const total = money(o.total_minor);
  return {
    order_id: o.id,
    cart_id: o.cart_id,
    status: o.status,
    items: items.map((i) => ({
      product_id: i.product_id,
      sku: i.sku,
      name: i.name,
      quantity: i.quantity,
      unit_price: money(i.unit_price_minor),
      line_total: money(i.unit_price_minor * i.quantity),
    })),
    total,
    approval_expires_at: o.approval_expires_at.toISOString(),
    decided_at: o.decided_at?.toISOString() ?? null,
    failure_reason: o.failure_reason,
    created_at: o.created_at.toISOString(),
    next_step: nextStep(o, total.display),
    idempotent_replay: replay,
  };
}

function nextStep(o: OrderRow, total: string): string {
  switch (o.status) {
    case 'pending_approval':
      return (
        `Waiting for a human to approve exactly ${total} in the store before ${o.approval_expires_at.toISOString()}. ` +
        'You cannot approve it yourself. Tell the user the total, then call get_order_status to see the decision. Do not run checkout again.'
      );
    case 'confirmed':
      return 'Approved. Stock is reserved and the order is confirmed. Tell the user.';
    case 'rejected':
      return 'The human rejected this order. Do not try again unless the user asks.';
    case 'expired':
      return 'Nobody approved in time. If the user still wants it, run checkout again with a new idempotency_key.';
    case 'failed':
      return `Could not confirm (${o.failure_reason}). Check the cart with get_cart, fix it, and run checkout again with a new idempotency_key.`;
  }
}

const notFound = (id: string) => new OrderError('order_not_found', `Order not found: ${id}`);
