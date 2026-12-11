import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Redis } from 'ioredis';
import { In, Repository } from 'typeorm';
import { formatMoney } from '../catalog/money.js';
import { Product } from '../catalog/product.entity.js';
import { ENV, Env } from '../config/env.js';
import { REDIS } from '../redis/redis.module.js';
import {
  AddToCartInput,
  CartLine,
  CartView,
  CreateCartInput,
  GetCartInput,
  UpdateCartItemInput,
} from './cart.schemas.js';
import { CartStore } from './cart.store.js';

/** A cart rule was broken (not found, out of stock, limits). The message is safe to show to the model. */
export class CartError extends Error {
  constructor(
    readonly code:
      | 'cart_not_found'
      | 'product_not_found'
      | 'out_of_stock'
      | 'quantity_limit'
      | 'line_limit'
      | 'idempotency_conflict',
    message: string,
  ) {
    super(message);
  }
}

@Injectable()
export class CartService {
  private readonly store: CartStore;

  constructor(
    @Inject(REDIS) redis: Redis,
    @Inject(ENV) private readonly env: Env,
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {
    this.store = new CartStore(redis, env.REDIS_KEY_PREFIX, {
      ttlSeconds: env.CART_TTL_SECONDS,
      maxQtyPerLine: env.CART_MAX_QTY_PER_LINE,
      maxLines: env.CART_MAX_LINES,
    });
  }

  /**
   * Every method takes `owner`: the `sub` of the caller's access token. A cart can only be
   * read or changed by the owner that created it. For anyone else it is "not found".
   */
  async create(input: CreateCartInput, owner: string): Promise<CartView> {
    const { id, replay } = await this.store.create(owner, input.idempotency_key);
    return this.view(owner, id, replay);
  }

  async get(input: GetCartInput, owner: string): Promise<CartView> {
    return this.view(owner, input.cart_id, false);
  }

  /** Removes a cart for good (used after the order is confirmed). */
  async remove(cartId: string): Promise<void> {
    await this.store.delete(cartId);
  }

  async add(input: AddToCartInput, owner: string): Promise<CartView> {
    const product = await this.resolve(input);
    if (product.stockQty <= 0) {
      throw new CartError('out_of_stock', `${product.name} (${product.sku}) is out of stock.`);
    }
    const res = await this.store.add(
      owner,
      input.cart_id,
      product.id,
      input.quantity,
      product.stockQty,
      input.idempotency_key,
    );
    switch (res.status) {
      case 'ok':
        return this.view(owner, input.cart_id, res.replay);
      case 'no_cart':
        throw notFound(input.cart_id);
      case 'qty_limit':
        throw new CartError(
          'quantity_limit',
          `Cannot add ${input.quantity}: the cart already has ${res.current} of ${product.sku} ` +
            `and the limit for this item is ${res.max} ` +
            `(stock ${product.stockQty}, max ${this.env.CART_MAX_QTY_PER_LINE} per line).`,
        );
      case 'line_limit':
        throw lineLimit(this.env.CART_MAX_LINES);
      case 'idem_mismatch':
        throw new CartError(
          'idempotency_conflict',
          'This idempotency_key was already used for a different add_to_cart call. Use a new key.',
        );
    }
  }

  async update(input: UpdateCartItemInput, owner: string): Promise<CartView> {
    const product = await this.resolve(input, input.quantity === 0);
    if (input.quantity > 0) {
      const max = Math.min(product.stockQty, this.env.CART_MAX_QTY_PER_LINE);
      if (input.quantity > max) {
        throw new CartError(
          'quantity_limit',
          `Quantity ${input.quantity} is too high for ${product.sku}: the limit is ${max} ` +
            `(stock ${product.stockQty}, max ${this.env.CART_MAX_QTY_PER_LINE} per line).`,
        );
      }
    }
    const res = await this.store.set(owner, input.cart_id, product.id, input.quantity);
    if (res.status === 'no_cart') throw notFound(input.cart_id);
    if (res.status === 'line_limit') throw lineLimit(this.env.CART_MAX_LINES);
    return this.view(owner, input.cart_id, false);
  }

  /**
   * Finds the product. For a removal we allow a product that left the catalog
   * (by id only), so the agent can still clean that line out of the cart.
   */
  private async resolve(
    ref: { product_id?: string; sku?: string },
    allowMissing = false,
  ): Promise<Pick<Product, 'id' | 'sku' | 'name' | 'stockQty'>> {
    const product = await this.products.findOne({
      where: ref.product_id ? { id: ref.product_id } : { sku: ref.sku },
      select: { id: true, sku: true, name: true, stockQty: true },
    });
    if (product) return product;
    if (allowMissing && ref.product_id) {
      return { id: ref.product_id, sku: '', name: '', stockQty: 0 };
    }
    throw new CartError('product_not_found', `Product not found: ${ref.product_id ?? ref.sku}`);
  }

  /** Reads the cart and prices it with live catalog prices and stock. */
  private async view(owner: string, cartId: string, replay: boolean): Promise<CartView> {
    const raw = await this.store.get(owner, cartId);
    if (!raw) throw notFound(cartId);

    const ids = [...raw.items.keys()];
    const rows = ids.length ? await this.products.findBy({ id: In(ids) }) : [];
    const byId = new Map(rows.map((p) => [p.id, p]));

    let subtotal = 0;
    let count = 0;
    let currency = 'USD';
    const lines: CartLine[] = ids.map((id) => {
      const qty = raw.items.get(id)!;
      count += qty;
      const p = byId.get(id);
      if (!p) {
        return {
          product_id: id,
          sku: null,
          name: null,
          quantity: qty,
          unit_price: null,
          line_total: null,
          available_qty: 0,
          issue: 'product_removed',
        };
      }
      currency = p.currency;
      const lineTotal = p.priceMinor * qty;
      subtotal += lineTotal;
      return {
        product_id: id,
        sku: p.sku,
        name: p.name,
        quantity: qty,
        unit_price: money(p.priceMinor, p.currency),
        line_total: money(lineTotal, p.currency),
        available_qty: p.stockQty,
        issue: p.stockQty < qty ? 'insufficient_stock' : null,
      };
    });
    // Stable order for the model and for tests: by SKU, removed products last.
    lines.sort((a, b) => (a.sku ?? '￿').localeCompare(b.sku ?? '￿'));

    return {
      cart_id: raw.id,
      items: lines,
      item_count: count,
      subtotal: money(subtotal, currency),
      has_issues: lines.some((l) => l.issue !== null),
      created_at: raw.createdAt,
      updated_at: raw.updatedAt,
      expires_at: new Date(Date.now() + Math.max(raw.expiresInMs, 0)).toISOString(),
      idempotent_replay: replay,
    };
  }
}

const money = (amountMinor: number, currency: string) => ({
  amount_minor: amountMinor,
  currency,
  display: formatMoney(amountMinor, currency),
});

const notFound = (id: string) =>
  new CartError('cart_not_found', `Cart not found or expired: ${id}. Create a new cart.`);

const lineLimit = (max: number) =>
  new CartError('line_limit', `A cart can hold at most ${max} different products.`);
