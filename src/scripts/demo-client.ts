/**
 * Terminal demo: what an AI agent does with this server, step by step.
 * Run the server first (npm start), then: npm run demo
 */
import { approverToken, connect } from './mcp-client.js';

const c = {
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  reset: '\x1b[0m',
  bold: '\x1b[1m',
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pause = Number(process.env.DEMO_PAUSE_MS ?? 900);

type Item = { id: string; sku: string; name: string; price: { display: string } };

// No token yet: the server answers 401, the SDK reads /.well-known/oauth-protected-resource/mcp,
// finds the authorization server and gets a token with client credentials.
const { client, provider } = await connect();
const granted = (await provider.tokens())?.scope ?? '';
console.log(`${c.bold}Agent signed in with OAuth 2.1 and connected to commerce-mcp${c.reset}`);
console.log(`  ${c.dim}client=demo-agent scopes:${c.reset} ${granted}\n`);
await sleep(pause);

const { tools } = await client.listTools();
console.log(`${c.cyan}> tools/list${c.reset}`);
for (const t of tools)
  console.log(`  ${c.green}${t.name}${c.reset} ${c.dim}- ${t.title}${c.reset}`);
await sleep(pause);

const userAsk = 'I need a diamond ring under $1,200, cheapest first';
console.log(`\n${c.yellow}User:${c.reset} "${userAsk}"`);
await sleep(pause);
const args = { query: 'diamond ring', max_price: 1200, sort: 'price_asc', limit: 3 };
console.log(`${c.cyan}> search_products${c.reset} ${JSON.stringify(args)}`);
const t0 = performance.now();
const found = await client.callTool({ name: 'search_products', arguments: args });
const ms1 = Math.round(performance.now() - t0);
const data = found.structuredContent as { total: number; items: Item[] };
console.log(`  ${data.total} matches ${c.dim}(${ms1} ms)${c.reset}`);
for (const p of data.items)
  console.log(`  - ${p.name} ${c.dim}${p.sku}${c.reset} ${c.green}${p.price.display}${c.reset}`);
await sleep(pause);

const pick = data.items[0];
console.log(`\n${c.cyan}> get_product${c.reset} {"sku":"${pick.sku}"}`);
const t1 = performance.now();
const detail = await client.callTool({ name: 'get_product', arguments: { sku: pick.sku } });
const ms2 = Math.round(performance.now() - t1);
const d = detail.structuredContent as Item & { description: string; stock_qty: number };
console.log(`  ${d.description}`);
console.log(`  Stock: ${d.stock_qty} ${c.dim}(${ms2} ms)${c.reset}`);
await sleep(pause);

// --- Cart: create, add (with a retry that must not double-add), view ---
const show = (res: Awaited<ReturnType<typeof client.callTool>>) =>
  res.structuredContent as {
    cart_id: string;
    item_count: number;
    subtotal: { display: string };
    idempotent_replay: boolean;
  };

console.log(`\n${c.yellow}User:${c.reset} "Great, add two of them to my cart"`);
await sleep(pause);
console.log(`${c.cyan}> create_cart${c.reset} {}`);
const cart = show(await client.callTool({ name: 'create_cart', arguments: {} }));
console.log(`  cart_id=${cart.cart_id.slice(0, 8)}... ${c.dim}(empty, expires in 24h)${c.reset}`);
await sleep(pause);

const addArgs = {
  cart_id: cart.cart_id,
  sku: pick.sku,
  quantity: 2,
  idempotency_key: `demo-${Date.now()}`,
};
console.log(
  `${c.cyan}> add_to_cart${c.reset} {"sku":"${pick.sku}","quantity":2,"idempotency_key":"demo-..."}`,
);
const added = show(await client.callTool({ name: 'add_to_cart', arguments: addArgs }));
console.log(`  ${added.item_count} items, subtotal ${c.green}${added.subtotal.display}${c.reset}`);
await sleep(pause);

console.log(
  `${c.cyan}> add_to_cart${c.reset} ${c.dim}(network timeout, agent retries with the same key)${c.reset}`,
);
const retried = show(await client.callTool({ name: 'add_to_cart', arguments: addArgs }));
console.log(
  `  idempotent_replay=${retried.idempotent_replay}, still ${retried.item_count} items, ${c.green}${retried.subtotal.display}${c.reset}`,
);
await sleep(pause);

console.log(`${c.cyan}> add_to_cart${c.reset} {"quantity":99} ${c.dim}(over the limit)${c.reset}`);
const tooMany = await client.callTool({
  name: 'add_to_cart',
  arguments: { cart_id: cart.cart_id, sku: pick.sku, quantity: 99 },
});
console.log(
  `  isError=${tooMany.isError} ${c.dim}${(tooMany.content as Array<{ text: string }>)[0].text}${c.reset}`,
);
await sleep(pause);

// --- Checkout: the agent asks, a human approves the exact total ---
console.log(`\n${c.yellow}User:${c.reset} "Buy them"`);
await sleep(pause);
console.log(`${c.cyan}> checkout${c.reset} {"cart_id":"...","idempotency_key":"buy-..."}`);
const checkoutArgs = { cart_id: cart.cart_id, idempotency_key: `buy-${Date.now()}` };
const order = (await client.callTool({ name: 'checkout', arguments: checkoutArgs }))
  .structuredContent as {
  order_id: string;
  status: string;
  total: { amount_minor: number; currency: string; display: string };
};
console.log(
  `  status=${c.yellow}${order.status}${c.reset}, total locked at ${c.green}${order.total.display}${c.reset} ${c.dim}(no stock taken yet)${c.reset}`,
);
await sleep(pause);

const base = new URL(process.env.MCP_URL ?? 'http://localhost:3000/mcp').origin;
const decide = (amount: number, token: string) =>
  fetch(`${base}/api/orders/${order.order_id}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ amount_minor: amount, currency: order.total.currency }),
  });

// The agent tries to approve its own order. Its token is bound to /mcp (wrong audience for the
// store API), and the authorization server never gives it orders:approve anyway.
console.log(`\n${c.yellow}Agent:${c.reset} tries to approve its own order`);
const self = await decide(order.total.amount_minor, (await provider.tokens())!.access_token);
const why = self.headers.get('www-authenticate')?.match(/error="[^"]+"/)?.[0] ?? '';
console.log(
  `  HTTP ${self.status} ${why} ${c.dim}(token is for /mcp only, and has no orders:approve)${c.reset}`,
);
await sleep(pause);
const humanToken = await approverToken();
console.log(
  `\n${c.yellow}Human (store app):${c.reset} approves ${c.dim}a wrong amount by mistake${c.reset}`,
);
const wrong = await decide(order.total.amount_minor - 100, humanToken);
console.log(
  `  HTTP ${wrong.status} ${c.dim}${((await wrong.json()) as { message: string }).message}${c.reset}`,
);
await sleep(pause);
console.log(`${c.yellow}Human (store app):${c.reset} approves exactly ${order.total.display}`);
const ok = await decide(order.total.amount_minor, humanToken);
console.log(
  `  HTTP ${ok.status} status=${c.green}${((await ok.json()) as { status: string }).status}${c.reset}`,
);
await sleep(pause);

console.log(
  `\n${c.cyan}> get_order_status${c.reset} {"order_id":"${order.order_id.slice(0, 8)}..."}`,
);
const st = await client.callTool({
  name: 'get_order_status',
  arguments: { order_id: order.order_id },
});
const text = (st.content as Array<{ text: string }>)[0].text.split('\n');
console.log(`  ${c.green}${text[0]}${c.reset}`);
console.log(`  ${c.dim}${text.at(-1)}${c.reset}`);
await client.close();
