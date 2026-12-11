import type { NextRequest } from 'next/server';
import { addToCart, updateCart } from '@/lib/handlers';
import { handleJson } from '@/lib/route';
import { store } from '@/lib/server';

export function POST(req: NextRequest) {
  return handleJson(req, (body, cartId) => addToCart(store, cartId, body));
}

export function PATCH(req: NextRequest) {
  return handleJson(req, (body, cartId) => updateCart(store, cartId, body));
}
