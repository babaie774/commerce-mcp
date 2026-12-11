import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import type { CartResult } from './handlers';
import { checkRequest, readJson, type HandlerResult } from './http';
import { CART_COOKIE } from './server';

/** Runs a JSON POST/PATCH handler with the CSRF check, and keeps the cart cookie in sync. */
export async function handleJson(
  req: NextRequest,
  fn: (body: unknown, cartId: string | undefined) => Promise<HandlerResult | CartResult>,
): Promise<NextResponse> {
  const refused = checkRequest(req);
  if (refused) return NextResponse.json({ code: 'forbidden', message: refused }, { status: 403 });
  const result = await fn(await readJson(req), req.cookies.get(CART_COOKIE)?.value);
  const res = NextResponse.json(result.body, { status: result.status });
  if ('cartId' in result && result.cartId !== undefined) setCartCookie(req, res, result.cartId);
  return res;
}

export function setCartCookie(req: NextRequest, res: NextResponse, cartId: string | null): void {
  if (cartId === null) {
    res.cookies.delete(CART_COOKIE);
    return;
  }
  res.cookies.set(CART_COOKIE, cartId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.nextUrl.protocol === 'https:',
    path: '/',
    maxAge: 60 * 60 * 24,
  });
}
