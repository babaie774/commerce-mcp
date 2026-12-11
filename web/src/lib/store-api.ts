import type { FetchLike, TokenSource } from './tokens';
import type { Cart, Order, SearchResult } from './types';

/** An error answer from the API. `status` and `code` come from the API; `message` is safe to show. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface SearchParams {
  q?: string;
  category?: string;
  max_price?: number;
  sort?: string;
}

/**
 * Server-side client of the commerce-mcp REST API. The catalog and cart calls are open;
 * the approver calls carry a token with orders:approve that only this server holds.
 */
export class StoreApi {
  private readonly fetch: FetchLike;

  constructor(
    private readonly baseUrl: string,
    private readonly approverTokens: TokenSource,
    fetchImpl?: FetchLike,
  ) {
    this.fetch = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  search(p: SearchParams): Promise<SearchResult> {
    const qs = new URLSearchParams({ limit: '12' });
    if (p.q) qs.set('query', p.q);
    if (p.category) qs.set('category', p.category);
    if (p.max_price !== undefined) qs.set('max_price', String(p.max_price));
    if (p.sort) qs.set('sort', p.sort);
    return this.request('GET', `/api/products?${qs}`);
  }

  createCart(idempotencyKey: string): Promise<Cart> {
    return this.request('POST', '/api/carts', { key: idempotencyKey });
  }

  getCart(cartId: string): Promise<Cart> {
    return this.request('GET', `/api/carts/${enc(cartId)}`);
  }

  addToCart(
    cartId: string,
    line: { product_id: string; quantity: number },
    idempotencyKey: string,
  ): Promise<Cart> {
    return this.request('POST', `/api/carts/${enc(cartId)}/items`, {
      body: line,
      key: idempotencyKey,
    });
  }

  updateCartItem(cartId: string, line: { product_id: string; quantity: number }): Promise<Cart> {
    return this.request('PATCH', `/api/carts/${enc(cartId)}/items`, { body: line });
  }

  checkout(cartId: string, idempotencyKey: string): Promise<Order> {
    return this.request('POST', '/api/orders', {
      body: { cart_id: cartId },
      key: idempotencyKey,
    });
  }

  async listPending(): Promise<Order[]> {
    const res = await this.request<{ orders: Order[] }>('GET', '/api/orders/pending?limit=50', {
      approver: true,
    });
    return res.orders;
  }

  approve(orderId: string, amount: { amount_minor: number; currency: string }): Promise<Order> {
    return this.request('POST', `/api/orders/${enc(orderId)}/approve`, {
      body: amount,
      approver: true,
    });
  }

  reject(orderId: string, reason?: string): Promise<Order> {
    return this.request('POST', `/api/orders/${enc(orderId)}/reject`, {
      body: reason ? { reason } : {},
      approver: true,
    });
  }

  private async request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; key?: string; approver?: boolean } = {},
  ): Promise<T> {
    const send = async () => {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      if (opts.key) headers['idempotency-key'] = opts.key;
      if (opts.approver) headers.authorization = `Bearer ${await this.approverTokens.get()}`;
      return this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: 'no-store',
      });
    };
    let res = await send();
    if (res.status === 401 && opts.approver) {
      // The token may be stale (dev server restarted). Get a new one once.
      this.approverTokens.invalidate();
      res = await send();
    }
    const text = await res.text();
    const data = text ? safeJson(text) : null;
    if (!res.ok) throw toApiError(res.status, data);
    return data as T;
  }
}

const enc = encodeURIComponent;

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 200) };
  }
}

/** Nest answers { code, message } for domain errors and { message, error } for validation. */
function toApiError(status: number, data: unknown): ApiError {
  const d = (data ?? {}) as { code?: unknown; message?: unknown; error?: unknown };
  const code = typeof d.code === 'string' ? d.code : status === 400 ? 'bad_request' : 'api_error';
  const message =
    typeof d.message === 'string'
      ? d.message
      : Array.isArray(d.message)
        ? d.message.join('; ')
        : `API answered HTTP ${status}`;
  return new ApiError(status, code, message);
}
