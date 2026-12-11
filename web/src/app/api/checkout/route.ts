import type { NextRequest } from 'next/server';
import { checkout } from '@/lib/handlers';
import { handleJson } from '@/lib/route';
import { store } from '@/lib/server';

export function POST(req: NextRequest) {
  return handleJson(req, (body, cartId) => checkout(store, cartId, body));
}
