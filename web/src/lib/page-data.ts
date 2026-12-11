import 'server-only';
import { cookies } from 'next/headers';
import { isUuid } from './schemas';
import { ApiError } from './store-api';
import { CART_COOKIE, store } from './server';
import type { Cart, Order } from './types';

/** The visitor's cart, or null when there is none (no cookie, expired, or already bought). */
export async function currentCart(): Promise<Cart | null> {
  const id = (await cookies()).get(CART_COOKIE)?.value;
  if (!isUuid(id)) return null;
  try {
    return await store.getCart(id);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function pendingOrders(): Promise<Order[]> {
  return store.listPending();
}

/** For the header: never let a count break the page. */
export async function headerCounts(): Promise<{ cart: number | null; pending: number | null }> {
  const [cart, pending] = await Promise.allSettled([currentCart(), pendingOrders()]);
  return {
    cart: cart.status === 'fulfilled' ? (cart.value?.item_count ?? 0) : null,
    pending: pending.status === 'fulfilled' ? pending.value.length : null,
  };
}
