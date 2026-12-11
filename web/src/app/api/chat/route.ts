import type { NextRequest } from 'next/server';
import { chat } from '@/lib/chat';
import { handleJson } from '@/lib/route';
import { getChatDeps } from '@/lib/server';

// The agent loop needs Node (crypto, the MCP client), and a model call can take a while.
export const runtime = 'nodejs';
export const maxDuration = 60;

export function POST(req: NextRequest) {
  return handleJson(req, async (body) => {
    const result = await chat(getChatDeps(), body);
    // Point the store's cart at the cart the agent filled, so the Cart page shows it.
    const cartId =
      result.status === 200 && 'cart_id' in result.body ? result.body.cart_id : undefined;
    return { ...result, cartId: cartId ?? undefined };
  });
}
