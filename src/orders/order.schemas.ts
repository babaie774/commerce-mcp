import { z } from 'zod';

/** Shapes shared by the MCP order tools and the REST order API. */

const orderId = z.uuid().describe('order_id from checkout.');

export const checkoutShape = {
  cart_id: z.uuid().describe('cart_id of the cart to buy.'),
  idempotency_key: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_\-:.]{8,100}$/, 'idempotency_key: 8-100 chars of letters, digits, _ - : .')
    .describe(
      'Required. A unique string for this checkout (for example a UUID). Retrying with the same key returns the same order.',
    ),
};
export const CheckoutInput = z.object(checkoutShape);
export type CheckoutInput = z.infer<typeof CheckoutInput>;

export const getOrderStatusShape = { order_id: orderId };
export const GetOrderStatusInput = z.object(getOrderStatusShape);
export type GetOrderStatusInput = z.infer<typeof GetOrderStatusInput>;

/** What the human approved. It must match the order to the cent, or the approval is refused. */
export const ApproveInput = z.object({
  order_id: orderId,
  amount_minor: z.number().int().min(1),
  currency: z.string().length(3).toUpperCase(),
});
export type ApproveInput = z.infer<typeof ApproveInput>;

export const RejectInput = z.object({
  order_id: orderId,
  reason: z.string().trim().max(200).optional(),
});
export type RejectInput = z.infer<typeof RejectInput>;

/** Query of GET /api/orders/pending (approver only). */
export const ListPendingInput = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListPendingInput = z.infer<typeof ListPendingInput>;

const money = z.object({
  amount_minor: z.number().int().describe('Amount in minor units (cents).'),
  currency: z.string(),
  display: z.string(),
});

export const ORDER_STATUSES = [
  'pending_approval',
  'confirmed',
  'rejected',
  'expired',
  'failed',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const orderViewShape = {
  order_id: z.string(),
  cart_id: z.string(),
  status: z
    .enum(ORDER_STATUSES)
    .describe(
      'pending_approval: waiting for a human. confirmed: approved and stock reserved. ' +
        'rejected / expired / failed: nothing will be charged.',
    ),
  items: z.array(
    z.object({
      product_id: z.string(),
      sku: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price: money,
      line_total: money,
    }),
  ),
  total: money.describe('The exact amount the human must approve. Prices are locked here.'),
  approval_expires_at: z.string(),
  decided_at: z.string().nullable(),
  failure_reason: z.string().nullable(),
  created_at: z.string(),
  next_step: z.string().describe('What the agent should do now.'),
  idempotent_replay: z.boolean(),
};
export const orderView = z.object(orderViewShape);
export type OrderView = z.infer<typeof orderView>;
