/**
 * OAuth scopes. One small scope per kind of action, so a client gets only what it needs:
 * a "browse only" agent can search but not buy, and no agent can approve its own order.
 */
export const SCOPES = {
  catalogRead: 'catalog:read',
  cartRead: 'cart:read',
  cartWrite: 'cart:write',
  ordersRead: 'orders:read',
  ordersWrite: 'orders:write',
  /** Human approval of a checkout. Never granted to an agent client. */
  ordersApprove: 'orders:approve',
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];

/** The scope each MCP tool needs. A tool missing here cannot be called (deny by default). */
export const TOOL_SCOPES: Readonly<Record<string, Scope>> = {
  search_products: SCOPES.catalogRead,
  get_product: SCOPES.catalogRead,
  get_cart: SCOPES.cartRead,
  create_cart: SCOPES.cartWrite,
  add_to_cart: SCOPES.cartWrite,
  update_cart_item: SCOPES.cartWrite,
  checkout: SCOPES.ordersWrite,
  get_order_status: SCOPES.ordersRead,
};

/** Scopes that make sense for the MCP endpoint (what the protected resource metadata lists). */
export const MCP_SCOPES: readonly Scope[] = [...new Set(Object.values(TOOL_SCOPES))];

export const ALL_SCOPES: readonly Scope[] = Object.values(SCOPES);

export function parseScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((s): s is string => typeof s === 'string');
  if (typeof value !== 'string') return [];
  return value.split(' ').filter(Boolean);
}

type JsonRpcMessage = { method?: unknown; params?: { name?: unknown } };

export type ScopeCheck = { ok: true } | { ok: false; missing: string[] };

/**
 * Decides, before the MCP server runs, if a JSON-RPC body is allowed for these scopes.
 * Only tools/call needs a scope: initialize, tools/list and pings are allowed for any valid token,
 * so a client can always see which tools exist and which scope each one needs.
 * Works for a single message and for a batch (array).
 */
export function checkToolScopes(body: unknown, granted: readonly string[]): ScopeCheck {
  const messages = (Array.isArray(body) ? body : [body]) as JsonRpcMessage[];
  const missing = new Set<string>();
  for (const m of messages) {
    if (!m || typeof m !== 'object' || m.method !== 'tools/call') continue;
    const name = typeof m.params?.name === 'string' ? m.params.name : '';
    // A name we do not know is not a registered tool: the MCP server answers "tool not found".
    // A test checks that every registered tool has an entry in TOOL_SCOPES.
    if (!Object.hasOwn(TOOL_SCOPES, name)) continue;
    const needed = TOOL_SCOPES[name];
    if (!granted.includes(needed)) missing.add(needed);
  }
  return missing.size ? { ok: false, missing: [...missing] } : { ok: true };
}
