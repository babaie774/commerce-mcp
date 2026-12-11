import type { NextRequest } from 'next/server';
import { decide } from '@/lib/handlers';
import { handleJson } from '@/lib/route';
import { store } from '@/lib/server';

export async function POST(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await ctx.params;
  return handleJson(req, (body) => decide(store, orderId, body));
}
