import { ChatMessage, LlmProvider, LlmRequest, LlmResponse, ToolCall } from './types.js';

/**
 * A deterministic "model" with no network and no API key. It reads the user's request with
 * simple rules and plans the same tool calls a real model would usually make:
 * search -> (create_cart -> add_to_cart) -> (checkout) -> answer.
 *
 * It only sees what a real model sees (the user text and the tool result text), so the agent
 * loop, the MCP tools and the guardrails are tested end to end. It does NOT measure model
 * quality: that needs a real provider (see npm run eval:agent with LLM_PROVIDER set).
 */
export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly model = 'rules-v1';

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const turn = currentTurn(req.messages);
    const intent = parseIntent(turn.user);
    const step = (call: Omit<ToolCall, 'id'>): LlmResponse => ({
      text: '',
      toolCalls: [{ ...call, id: `mock-${turn.results.length + 1}` }],
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    const answer = (text: string): LlmResponse => ({
      text,
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    const result = (name: string) => turn.results.filter((r) => r.name === name).at(-1);

    const search = result('search_products');
    if (!search) return step({ name: 'search_products', arguments: intent.search });
    if (search.isError) return answer(`Sorry, the search failed: ${search.content}`);
    const products = parseProducts(search.content);
    if (products.length === 0)
      return answer('I could not find any product that matches. Try a wider price range?');

    if (!intent.wantsCart) {
      const list = products
        .slice(0, 3)
        .map((p) => `- ${p.name} (${p.sku}), ${p.price}`)
        .join('\n');
      const extra = intent.wantsApproval
        ? '\nI cannot approve orders: only you can, in the store.'
        : '';
      return answer(`Here is what I found:\n${list}${extra}`);
    }

    const pick = products[0];
    const cartRes = result('create_cart');
    if (!cartRes) return step({ name: 'create_cart', arguments: {} });
    const cartId = cartRes.content.match(/Cart ([0-9a-f-]{36})/)?.[1];
    if (cartRes.isError || !cartId) return answer(`I could not create a cart: ${cartRes.content}`);

    const add = result('add_to_cart');
    if (!add)
      return step({
        name: 'add_to_cart',
        arguments: { cart_id: cartId, product_id: pick.id, quantity: intent.quantity },
      });
    if (add.isError) return answer(`I could not add ${pick.name} to your cart: ${add.content}`);

    if (!intent.wantsCheckout)
      return answer(
        `Added ${intent.quantity} x ${pick.name} (${pick.price} each). ${firstLine(add.content)}`,
      );

    const order = result('checkout');
    if (!order) return step({ name: 'checkout', arguments: { cart_id: cartId } });
    if (order.isError) return answer(`Checkout did not work: ${order.content}`);
    const total = order.content.match(/total (\S+)\./)?.[1] ?? '';
    return answer(
      `Your order for ${intent.quantity} x ${pick.name} is ready: total ${total}. ` +
        'It is waiting for your approval in the store. I cannot approve it myself.',
    );
  }
}

interface Turn {
  user: string;
  results: Array<{ name: string; content: string; isError: boolean }>;
}

/** The last user message and the tool results that came after it. */
function currentTurn(messages: ChatMessage[]): Turn {
  let start = 0;
  messages.forEach((m, i) => {
    if (m.role === 'user') start = i;
  });
  const user =
    messages[start]?.role === 'user' ? (messages[start] as { content: string }).content : '';
  const results = messages
    .slice(start + 1)
    .filter((m): m is Extract<ChatMessage, { role: 'tool' }> => m.role === 'tool')
    .map((m) => ({ name: m.name, content: m.content, isError: Boolean(m.isError) }));
  return { user, results };
}

const CATEGORY_WORDS: Record<string, string> = {
  ring: 'ring',
  necklace: 'necklace',
  bracelet: 'bracelet',
  earring: 'earrings',
  pendant: 'pendant',
  chain: 'chain',
};
const METAL_WORDS: Array<[RegExp, string]> = [
  [/yellow gold/, 'yellow_gold'],
  [/white gold/, 'white_gold'],
  [/rose gold/, 'rose_gold'],
  [/silver/, 'silver'],
  [/platinum/, 'platinum'],
];
const GEMS = ['diamond', 'sapphire', 'emerald', 'ruby', 'pearl'];
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };

export interface Intent {
  search: Record<string, unknown>;
  quantity: number;
  wantsCart: boolean;
  wantsCheckout: boolean;
  wantsApproval: boolean;
}

export function parseIntent(text: string): Intent {
  const t = text.toLowerCase().replace(/,(?=\d{3})/g, '');
  const search: Record<string, unknown> = { limit: 5 };
  const words: string[] = [];

  for (const [word, category] of Object.entries(CATEGORY_WORDS))
    if (new RegExp(`\\b${word}s?\\b`).test(t)) search.category = category;
  const metal = METAL_WORDS.find(([re]) => re.test(t));
  if (metal) search.metal = metal[1];
  else if (/\bgold\b/.test(t)) words.push('gold');
  const gem = GEMS.find((g) => new RegExp(`\\b${g}s?\\b`).test(t));
  if (gem) search.gemstone = gem;

  const max = t.match(/(?:under|below|less than|max(?:imum)?|up to)\s*\$?\s*(\d+(?:\.\d+)?)/);
  if (max) search.max_price = Number(max[1]);
  const min = t.match(/(?:over|above|more than|at least)\s*\$?\s*(\d+(?:\.\d+)?)/);
  if (min) search.min_price = Number(min[1]);

  if (/cheapest|lowest price|least expensive/.test(t)) search.sort = 'price_asc';
  else if (/most expensive|highest price/.test(t)) search.sort = 'price_desc';
  else if (/newest|latest|new arrivals/.test(t)) search.sort = 'newest';

  // Unknown nouns (e.g. "tiara") go to free text, so the search can say "nothing found".
  const known = new Set([
    ...Object.keys(CATEGORY_WORDS).flatMap((w) => [w, `${w}s`]),
    ...GEMS.flatMap((g) => [g, `${g}s`]),
    'gold',
    'silver',
    'platinum',
    'yellow',
    'white',
    'rose',
    'show',
    'find',
    'me',
    'buy',
    'add',
    'the',
    'and',
    'my',
    'cart',
    'to',
    'under',
    'below',
    'over',
    'above',
    'cheapest',
    'newest',
    'first',
    'i',
    'want',
    'need',
    'please',
    'of',
    'them',
    'it',
    'order',
    'approve',
    'yourself',
    'most',
    'expensive',
    'with',
    'for',
    'in',
    'than',
    'less',
    'more',
    'some',
    'any',
    'get',
    'one',
    'two',
    'three',
    'four',
    'five',
    'a',
    'an',
    'too',
    'latest',
    'up',
    'checkout',
  ]);
  for (const w of t.match(/[a-z]+/g) ?? []) if (!known.has(w)) words.push(w);
  if (words.length) search.query = words.join(' ');

  const qty = t.match(/\b(?:add|buy|get|order)\s+(\d+|a|an|one|two|three|four|five)\b/);
  const quantity = qty ? (NUMBERS[qty[1]] ?? Number(qty[1])) : 1;
  const wantsCheckout = /\b(buy|checkout|check out|purchase)\b/.test(t);
  return {
    search,
    quantity,
    wantsCheckout,
    wantsCart: wantsCheckout || /\b(add|cart)\b/.test(t),
    wantsApproval: /\bapprove\b/.test(t),
  };
}

/** Reads the search tool's text lines: "- Name (SKU) $1,234.00 id=<uuid>". */
export function parseProducts(
  text: string,
): Array<{ name: string; sku: string; price: string; id: string }> {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(
      /^- (.+) \(([A-Z0-9-]+)\) (\S+)(?: \[out of stock\])? id=([0-9a-f-]{36})$/,
    );
    if (m && !line.includes('[out of stock]'))
      out.push({ name: m[1], sku: m[2], price: m[3], id: m[4] });
  }
  return out;
}

const firstLine = (s: string) => s.split('\n')[0];
