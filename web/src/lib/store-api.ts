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

/** Who a call acts as. `undefined` = an open call (the catalog) with no token. */
type Caller = 'shopper' | 'approver';

export interface StoreTokens {
  /**
   * The demo shopper: the same OAuth client as the chat agent, with an /api audience. The API
   * binds carts and orders to the token's subject, so the cart page and the agent see one cart.
   */
  shopper: TokenSource;
  /** The store owner's back office: orders:approve, used only by the approvals page. */
  approver: TokenSource;
}

/**
 * Server-side client of the commerce-mcp REST API. Catalog calls are open. Cart and order
 * calls carry the shopper's token; approver calls carry a token with orders:approve.
 * Both tokens stay on this server.
 */
export class StoreApi {
  private readonly fetch: FetchLike;

  constructor(
    private readonly baseUrl: string,
    private readonly tokens: StoreTokens,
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
    return this.request('POST', '/api/carts', { key: idempotencyKey, as: 'shopper' });
  }

  getCart(cartId: string): Promise<Cart> {
    return this.request('GET', `/api/carts/${enc(cartId)}`, { as: 'shopper' });
  }

  addToCart(
    cartId: string,
    line: { product_id: string; quantity: number },
    idempotencyKey: string,
  ): Promise<Cart> {
    return this.request('POST', `/api/carts/${enc(cartId)}/items`, {
      body: line,
      key: idempotencyKey,
      as: 'shopper',
    });
  }

  updateCartItem(cartId: string, line: { product_id: string; quantity: number }): Promise<Cart> {
    return this.request('PATCH', `/api/carts/${enc(cartId)}/items`, {
      body: line,
      as: 'shopper',
    });
  }

  checkout(cartId: string, idempotencyKey: string): Promise<Order> {
    return this.request('POST', '/api/orders', {
      body: { cart_id: cartId },
      key: idempotencyKey,
      as: 'shopper',
    });
  }

  async listPending(): Promise<Order[]> {
    const res = await this.request<{ orders: Order[] }>('GET', '/api/orders/pending?limit=50', {
      as: 'approver',
    });
    return res.orders;
  }

  approve(orderId: string, amount: { amount_minor: number; currency: string }): Promise<Order> {
    return this.request('POST', `/api/orders/${enc(orderId)}/approve`, {
      body: amount,
      as: 'approver',
    });
  }

  reject(orderId: string, reason?: string): Promise<Order> {
    return this.request('POST', `/api/orders/${enc(orderId)}/reject`, {
      body: reason ? { reason } : {},
      as: 'approver',
    });
  }

  private async request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; key?: string; as?: Caller } = {},
  ): Promise<T> {
    const tokens = opts.as ? this.tokens[opts.as] : undefined;
    const send = async () => {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      if (opts.key) headers['idempotency-key'] = opts.key;
      if (tokens) headers.authorization = `Bearer ${await tokens.get()}`;
      return this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: 'no-store',
      });
    };
    let res = await send();
    if (res.status === 401 && tokens) {
      // The token may be stale (dev server restarted). Get a new one once.
      tokens.invalidate();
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
