import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  CheckoutInput,
  checkoutShape,
  GetOrderStatusInput,
  getOrderStatusShape,
  OrderView,
  orderViewShape,
} from '../../orders/order.schemas.js';
import { OrderError, OrderService } from '../../orders/order.service.js';

/**
 * Order tools. There is deliberately no "approve" tool: the agent can ask to buy,
 * but only a human with the approver key can say yes. `owner` is the `sub` of the
 * caller's token: an agent sees only orders made with its own user's carts.
 */
export function registerOrderTools(server: McpServer, orders: OrderService, owner: string): void {
  server.registerTool(
    'checkout',
    {
      title: 'Checkout (needs human approval)',
      description:
        'Turn a cart into an order that waits for human approval. Prices and the total are locked here. ' +
        'No money moves and no stock is taken until a human approves the exact total in the store. ' +
        'The cart must have no issues (check get_cart first). idempotency_key is required: a retry with the same key returns the same order.',
      inputSchema: checkoutShape,
      outputSchema: orderViewShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) => handle(CheckoutInput, args, (input) => orders.checkout(input, owner)),
  );

  server.registerTool(
    'get_order_status',
    {
      title: 'Get order status',
      description:
        'Show an order: status (pending_approval, confirmed, rejected, expired, failed), lines, locked total, and what to do next.',
      inputSchema: getOrderStatusShape,
      outputSchema: orderViewShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => handle(GetOrderStatusInput, args, (input) => orders.status(input, owner)),
  );
}

async function handle<T>(
  schema: z.ZodType<T>,
  args: unknown,
  fn: (input: T) => Promise<OrderView>,
): Promise<CallToolResult> {
  const parsed = schema.safeParse(args);
  if (!parsed.success) return toolError(parsed.error.issues.map((i) => i.message).join('; '));
  try {
    const order = await fn(parsed.data);
    return { content: [{ type: 'text', text: summarize(order) }], structuredContent: order };
  } catch (e) {
    if (e instanceof OrderError) return toolError(e.message);
    throw e;
  }
}

export function summarize(o: OrderView): string {
  const head =
    (o.idempotent_replay ? 'Already done earlier (same idempotency_key), nothing changed.\n' : '') +
    `Order ${o.order_id}: ${o.status.replace('_', ' ')}, total ${o.total.display}.`;
  const lines = o.items.map(
    (l) => `- ${l.quantity} x ${l.name} (${l.sku}) = ${l.line_total.display}`,
  );
  return [head, ...lines, o.next_step].join('\n');
}

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
