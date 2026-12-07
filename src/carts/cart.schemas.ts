import { z } from 'zod';

/** Shapes shared by the MCP cart tools and the REST cart API. */

const idempotencyKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_\-:.]{8,100}$/, 'idempotency_key: 8-100 chars of letters, digits, _ - : .')
  .optional()
  .describe(
    'Any unique string you choose for this action (for example a UUID). If you retry the same call with the same key, it is applied only once.',
  );

export const createCartShape = { idempotency_key: idempotencyKey };
export const CreateCartInput = z.object(createCartShape);
export type CreateCartInput = z.infer<typeof CreateCartInput>;

const cartId = z.uuid().describe('cart_id from create_cart.');
const productRef = {
  product_id: z.uuid().optional().describe('Product id from search results.'),
  sku: z.string().trim().max(40).optional().describe('Product SKU, e.g. JW-RIN-0001.'),
};
const oneProduct = (v: { product_id?: string; sku?: string }) =>
  Boolean(v.product_id) !== Boolean(v.sku);
const oneProductMsg = { message: 'Give exactly one of product_id or sku' };

export const addToCartShape = {
  cart_id: cartId,
  ...productRef,
  quantity: z.number().int().min(1).max(100).default(1).describe('How many to add (default 1).'),
  idempotency_key: idempotencyKey,
};
export const AddToCartInput = z.object(addToCartShape).refine(oneProduct, oneProductMsg);
export type AddToCartInput = z.infer<typeof AddToCartInput>;

export const updateCartItemShape = {
  cart_id: cartId,
  ...productRef,
  quantity: z.number().int().min(0).max(100).describe('New exact quantity. 0 removes the line.'),
};
export const UpdateCartItemInput = z.object(updateCartItemShape).refine(oneProduct, oneProductMsg);
export type UpdateCartItemInput = z.infer<typeof UpdateCartItemInput>;

export const getCartShape = { cart_id: cartId };
export const GetCartInput = z.object(getCartShape);
export type GetCartInput = z.infer<typeof GetCartInput>;

const money = z.object({
  amount_minor: z.number().int().describe('Amount in minor units (cents).'),
  currency: z.string(),
  display: z.string(),
});
export type Money = z.infer<typeof money>;

export const cartLine = z.object({
  product_id: z.string(),
  sku: z.string().nullable(),
  name: z.string().nullable(),
  quantity: z.number().int(),
  unit_price: money.nullable(),
  line_total: money.nullable(),
  available_qty: z.number().int().describe('Units in stock right now.'),
  issue: z
    .enum(['insufficient_stock', 'product_removed'])
    .nullable()
    .describe('Set when this line cannot be bought as it is. Fix it before checkout.'),
});
export type CartLine = z.infer<typeof cartLine>;

export const cartViewShape = {
  cart_id: z.string(),
  items: z.array(cartLine),
  item_count: z.number().int().describe('Total units across all lines.'),
  subtotal: money.describe('Sum of line totals at current prices. No tax or shipping yet.'),
  has_issues: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  expires_at: z.string().describe('The cart is deleted if it is not changed before this time.'),
  idempotent_replay: z
    .boolean()
    .describe('true when this call repeated an earlier one with the same idempotency_key.'),
};
export const cartView = z.object(cartViewShape);
export type CartView = z.infer<typeof cartView>;
