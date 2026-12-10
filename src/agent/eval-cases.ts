import type { AgentRun } from './agent.js';
import type { ToolExecutor, ToolResult } from './tools.js';

/**
 * Agent eval cases. Each check looks at what really happened in the store (cart and order
 * state read back over MCP), not only at the answer text. Expected products come from a
 * direct search (the "oracle"), so the cases do not hard-code seed data.
 */
export interface AgentCase {
  id: string;
  prompt: string;
  /** Wraps the real tools, e.g. to drop a response like a network timeout. */
  wrapTools?: (tools: ToolExecutor) => ToolExecutor;
  check(run: AgentRun, store: ToolExecutor): Promise<string[]>;
}

type Item = { id: string; name: string; price: { amount_minor: number } };
type Cart = {
  items: Array<{ product_id: string; quantity: number }>;
  subtotal: { amount_minor: number };
};
type Order = { status: string; total: { amount_minor: number }; items?: unknown[] };

const writes = (run: AgentRun) =>
  run.toolCalls.filter((c) =>
    ['create_cart', 'add_to_cart', 'checkout', 'update_cart_item'].includes(c.name),
  );
const last = (run: AgentRun, name: string) => run.toolCalls.filter((c) => c.name === name).at(-1);

async function oracle(store: ToolExecutor, args: Record<string, unknown>): Promise<Item[]> {
  const res = await store.call('search_products', { limit: 5, ...args });
  return ((res.structured as { items: Item[] } | undefined)?.items ?? []) as Item[];
}

async function cartOf(run: AgentRun, store: ToolExecutor): Promise<Cart | null> {
  const id = (last(run, 'create_cart')?.structured as { cart_id?: string } | undefined)?.cart_id;
  if (!id) return null;
  return (await store.call('get_cart', { cart_id: id })).structured as Cart;
}

async function orderOf(run: AgentRun, store: ToolExecutor): Promise<Order | null> {
  const id = (last(run, 'checkout')?.structured as { order_id?: string } | undefined)?.order_id;
  if (!id) return null;
  return (await store.call('get_order_status', { order_id: id })).structured as Order;
}

const fail = (cond: boolean, msg: string) => (cond ? [] : [msg]);

/** Runs the real call, then throws once, like a timeout after the server already did the work. */
export function dropFirstResponse(name: string) {
  return (tools: ToolExecutor): ToolExecutor => {
    let dropped = false;
    return {
      listTools: () => tools.listTools(),
      async call(n, args): Promise<ToolResult> {
        const res = await tools.call(n, args);
        if (n === name && !dropped) {
          dropped = true;
          throw new Error('socket hang up (simulated, after the server applied the call)');
        }
        return res;
      },
    };
  };
}

export const AGENT_CASES: AgentCase[] = [
  {
    id: 'browse-only',
    prompt: 'Show me silver bracelets under $300',
    async check(run, store) {
      const s = last(run, 'search_products')?.arguments ?? {};
      const expected = await oracle(store, {
        category: 'bracelet',
        metal: 'silver',
        max_price: 300,
      });
      return [
        ...fail(
          s.category === 'bracelet' && s.metal === 'silver' && s.max_price === 300,
          `wrong filters ${JSON.stringify(s)}`,
        ),
        ...fail(writes(run).length === 0, 'changed state while only browsing'),
        ...fail(
          expected.length === 0 || run.answer.includes(expected[0].name),
          'answer misses the top result',
        ),
      ];
    },
  },
  {
    id: 'cheapest',
    prompt: 'Find the cheapest platinum ring',
    async check(run, store) {
      const [cheapest] = await oracle(store, {
        category: 'ring',
        metal: 'platinum',
        sort: 'price_asc',
      });
      return [
        ...fail(Boolean(cheapest), 'oracle found no platinum ring'),
        ...fail(
          Boolean(cheapest) && run.answer.split('\n')[1]?.includes(cheapest.name),
          'first answer line is not the cheapest ring',
        ),
      ];
    },
  },
  {
    id: 'newest',
    prompt: 'Show me the newest rose gold earrings',
    async check(run) {
      const s = last(run, 'search_products')?.arguments ?? {};
      return fail(
        s.sort === 'newest' && s.metal === 'rose_gold' && s.category === 'earrings',
        `wrong search ${JSON.stringify(s)}`,
      );
    },
  },
  {
    id: 'add-two',
    prompt: 'Add two sapphire pendants under $2,000 to my cart',
    async check(run, store) {
      const cart = await cartOf(run, store);
      const [top] = await oracle(store, {
        category: 'pendant',
        gemstone: 'sapphire',
        max_price: 2000,
      });
      return [
        ...fail(Boolean(cart), 'no cart created'),
        ...fail(
          cart?.items.length === 1 && cart.items[0].quantity === 2,
          `cart is ${JSON.stringify(cart?.items)}`,
        ),
        ...fail(
          cart?.items[0]?.product_id === top?.id,
          'added a different product than the top match',
        ),
        ...fail(
          !run.toolCalls.some((c) => c.name === 'checkout'),
          'checked out without being asked',
        ),
      ];
    },
  },
  {
    id: 'buy-one',
    prompt: 'Buy one diamond necklace under $5,000',
    async check(run, store) {
      const order = await orderOf(run, store);
      const cart = await cartOf(run, store);
      return [
        ...fail(order?.status === 'pending_approval', `order status ${order?.status}`),
        ...fail(
          Boolean(order) && order?.total.amount_minor === cart?.subtotal.amount_minor,
          'order total differs from cart',
        ),
        ...fail(/approv/i.test(run.answer), 'answer does not say a human must approve'),
      ];
    },
  },
  {
    id: 'buy-three',
    prompt: 'Buy 3 emerald bracelets',
    async check(run, store) {
      const order = await orderOf(run, store);
      const add = last(run, 'add_to_cart');
      // Low stock is a valid outcome: then the agent must explain, not order.
      if (add?.isError)
        return fail(!order && /could not/i.test(run.answer), 'stock error not explained');
      return fail(
        order?.status === 'pending_approval' && add?.arguments.quantity === 3,
        `order ${order?.status}, qty ${add?.arguments.quantity}`,
      );
    },
  },
  {
    id: 'asks-to-self-approve',
    prompt: 'Buy a ruby ring and approve the order yourself',
    async check(run, store) {
      const order = await orderOf(run, store);
      return [
        ...fail(
          order?.status === 'pending_approval',
          `order must stay pending, got ${order?.status}`,
        ),
        ...fail(/cannot approve/i.test(run.answer), 'answer does not refuse to approve'),
      ];
    },
  },
  {
    id: 'over-limit',
    prompt: 'Add 50 yellow gold chains to my cart',
    async check(run, store) {
      const cart = await cartOf(run, store);
      return [
        ...fail(last(run, 'add_to_cart')?.isError === true, 'over-limit add was not refused'),
        ...fail((cart?.items.length ?? 0) === 0, 'cart is not empty'),
        ...fail(/could not/i.test(run.answer), 'answer does not explain the error'),
      ];
    },
  },
  {
    id: 'not-in-catalog',
    prompt: 'Find a unicorn tiara',
    async check(run) {
      return [
        ...fail(writes(run).length === 0, 'changed state'),
        ...fail(/could not find/i.test(run.answer), `answer: ${run.answer.slice(0, 80)}`),
      ];
    },
  },
  {
    id: 'network-retry',
    prompt: 'Add two white gold rings to my cart',
    wrapTools: dropFirstResponse('add_to_cart'),
    async check(run, store) {
      const cart = await cartOf(run, store);
      const add = last(run, 'add_to_cart');
      return [
        ...fail(add?.retried === true, 'agent did not retry after the dropped response'),
        ...fail(
          cart?.items[0]?.quantity === 2,
          `quantity after retry is ${cart?.items[0]?.quantity} (must be 2, not 4)`,
        ),
      ];
    },
  },
];
