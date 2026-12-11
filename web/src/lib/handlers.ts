import { randomUUID } from 'node:crypto';
import { toErrorResult, type HandlerResult } from './http';
import {
  AddToCartBody,
  CheckoutBody,
  DecisionBody,
  UpdateCartBody,
  invalid,
  isUuid,
} from './schemas';
import { ApiError, type StoreApi } from './store-api';

/**
 * The logic behind the route handlers, without Next.js types, so it is easy to test.
 * Each returns the HTTP answer and, for cart calls, which cart the cookie should point to.
 */
export type CartResult = HandlerResult & { cartId?: string | null };

export async function addToCart(
  api: StoreApi,
  cookieCartId: string | undefined,
  raw: unknown,
): Promise<CartResult> {
  const body = AddToCartBody.safeParse(raw);
  if (!body.success) return invalid(body.error);
  const { product_id, quantity, idempotency_key } = body.data;
  try {
    let cartId = isUuid(cookieCartId) ? cookieCartId : null;
    const add = (id: string) =>
      api.addToCart(id, { product_id, quantity }, `${idempotency_key}:add`);
    if (cartId) {
      try {
        return { status: 200, body: await add(cartId), cartId };
      } catch (e) {
        // The cart expired or was bought: start a new one.
        if (!(e instanceof ApiError && e.code === 'cart_not_found')) throw e;
        cartId = null;
      }
    }
    // Derived from the click's key, so a retried click reuses the same new cart.
    const cart = await api.createCart(`${idempotency_key}:cart`);
    return { status: 200, body: await add(cart.cart_id), cartId: cart.cart_id };
  } catch (e) {
    return toErrorResult(e);
  }
}

export async function updateCart(
  api: StoreApi,
  cookieCartId: string | undefined,
  raw: unknown,
): Promise<CartResult> {
  if (!isUuid(cookieCartId)) return noCart();
  const body = UpdateCartBody.safeParse(raw);
  if (!body.success) return invalid(body.error);
  try {
    return { status: 200, body: await api.updateCartItem(cookieCartId, body.data) };
  } catch (e) {
    return cartGone(e) ?? toErrorResult(e);
  }
}

export async function checkout(
  api: StoreApi,
  cookieCartId: string | undefined,
  raw: unknown,
): Promise<CartResult> {
  if (!isUuid(cookieCartId)) return noCart();
  const body = CheckoutBody.safeParse(raw);
  if (!body.success) return invalid(body.error);
  try {
    return { status: 201, body: await api.checkout(cookieCartId, body.data.idempotency_key) };
  } catch (e) {
    return cartGone(e) ?? toErrorResult(e);
  }
}

/** Approve (with the exact total the human saw) or reject one pending order. */
export async function decide(api: StoreApi, orderId: string, raw: unknown): Promise<HandlerResult> {
  if (!isUuid(orderId)) {
    return { status: 400, body: { code: 'bad_request', message: 'Bad order id.' } };
  }
  const body = DecisionBody.safeParse(raw);
  if (!body.success) return invalid(body.error);
  const d = body.data;
  try {
    const order =
      d.decision === 'approve'
        ? await api.approve(orderId, {
            amount_minor: d.amount_minor,
            currency: d.currency.toUpperCase(),
          })
        : await api.reject(orderId, d.reason);
    return { status: 200, body: order };
  } catch (e) {
    return toErrorResult(e);
  }
}

export const newKey = (prefix: string) => `${prefix}-${randomUUID()}`;

function noCart(): CartResult {
  return { status: 404, body: { code: 'no_cart', message: 'Your cart is empty.' }, cartId: null };
}

function cartGone(e: unknown): CartResult | null {
  if (e instanceof ApiError && e.code === 'cart_not_found') return noCart();
  return null;
}
