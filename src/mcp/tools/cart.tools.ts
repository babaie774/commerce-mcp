import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  AddToCartInput,
  addToCartShape,
  CartView,
  cartViewShape,
  CreateCartInput,
  createCartShape,
  GetCartInput,
  getCartShape,
  UpdateCartItemInput,
  updateCartItemShape,
} from '../../carts/cart.schemas.js';
import { CartError, CartService } from '../../carts/cart.service.js';

/**
 * Cart tools. They change state, but only inside a cart (no money moves),
 * so none of them is destructive. `owner` is the `sub` of the caller's token:
 * every cart belongs to the user who created it.
 */
export function registerCartTools(server: McpServer, carts: CartService, owner: string): void {
  server.registerTool(
    'create_cart',
    {
      title: 'Create cart',
      description:
        'Create an empty shopping cart and get its cart_id. Pass an idempotency_key so a retry does not create a second cart. ' +
        'Idle carts expire (see expires_at).',
      inputSchema: createCartShape,
      outputSchema: cartViewShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) => handle(CreateCartInput, args, (input) => carts.create(input, owner)),
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add to cart',
      description:
        'Add a product (by product_id or sku) to a cart. Quantity adds to what is already there. ' +
        'Stock is checked. Pass an idempotency_key: if you retry after a timeout with the same key, the item is not added twice.',
      inputSchema: addToCartShape,
      outputSchema: cartViewShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) => handle(AddToCartInput, args, (input) => carts.add(input, owner)),
  );

  server.registerTool(
    'update_cart_item',
    {
      title: 'Update cart item',
      description:
        'Set the exact quantity of a product in a cart. quantity 0 removes the line. Safe to retry.',
      inputSchema: updateCartItemShape,
      outputSchema: cartViewShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args) => handle(UpdateCartItemInput, args, (input) => carts.update(input, owner)),
  );

  server.registerTool(
    'get_cart',
    {
      title: 'Get cart',
      description:
        'Show a cart with live prices, line totals, subtotal and stock issues. Check has_issues before checkout.',
      inputSchema: getCartShape,
      outputSchema: cartViewShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => handle(GetCartInput, args, (input) => carts.get(input, owner)),
  );
}

async function handle<T>(
  schema: z.ZodType<T>,
  args: unknown,
  fn: (input: T) => Promise<CartView>,
): Promise<CallToolResult> {
  // The SDK checked the base shape; refines (product_id xor sku) need the full schema.
  const parsed = schema.safeParse(args);
  if (!parsed.success) return toolError(parsed.error.issues.map((i) => i.message).join('; '));
  try {
    const cart = await fn(parsed.data);
    return { content: [{ type: 'text', text: summarize(cart) }], structuredContent: cart };
  } catch (e) {
    if (e instanceof CartError) return toolError(e.message);
    throw e;
  }
}

export function summarize(cart: CartView): string {
  const head =
    (cart.idempotent_replay
      ? 'Already done earlier (same idempotency_key), nothing changed.\n'
      : '') +
    `Cart ${cart.cart_id}: ${cart.item_count} item(s), subtotal ${cart.subtotal.display}.`;
  const lines = cart.items.map((l) => {
    const name = l.name ? `${l.name} (${l.sku})` : `Removed product ${l.product_id}`;
    const total = l.line_total ? ` = ${l.line_total.display}` : '';
    const issue = l.issue ? ` [${l.issue.replace('_', ' ')}, available ${l.available_qty}]` : '';
    return `- ${l.quantity} x ${name}${total}${issue}`;
  });
  return [head, ...lines].join('\n');
}

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
