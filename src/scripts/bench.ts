/**
 * Latency benchmark over real MCP calls (HTTP + JSON-RPC + Postgres).
 * Usage: RATE_LIMIT_MAX=100000 npm start (in another terminal), then npm run bench
 * The bench sends a few thousand calls with one client, so the default per-token
 * rate limit (300 per minute) would answer 429 for most of them.
 */
import { connect, MCP_URL } from './mcp-client.js';

const N = Number(process.env.BENCH_N ?? 300);
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY ?? 10);

const queries = [
  { query: 'diamond ring', max_price: 1500 },
  { category: 'necklace', sort: 'price_asc' },
  { query: 'gold hoop earrings' },
  { query: 'anniversary present for my wife, maybe a sapphire' },
  { metal: 'platinum', min_price: 500, max_price: 3000 },
];

function pct(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function run(tool: string, argsFor: (i: number) => Record<string, unknown>) {
  const clients = await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => (await connect()).client),
  );
  const times: number[] = [];
  let errors = 0;
  let next = 0;
  const started = performance.now();
  await Promise.all(
    clients.map(async (client) => {
      while (next < N) {
        const i = next++;
        const t0 = performance.now();
        const res = await client.callTool({ name: tool, arguments: argsFor(i) });
        times.push(performance.now() - t0);
        if (res.isError) errors++;
      }
    }),
  );
  const wall = (performance.now() - started) / 1000;
  await Promise.all(clients.map((c) => c.close()));
  times.sort((a, b) => a - b);
  return {
    tool,
    calls: times.length,
    concurrency: CONCURRENCY,
    errors,
    p50_ms: +pct(times, 50).toFixed(1),
    p95_ms: +pct(times, 95).toFixed(1),
    p99_ms: +pct(times, 99).toFixed(1),
    throughput_rps: +(times.length / wall).toFixed(0),
  };
}

// warm up connections and Postgres caches
const warm = (await connect()).client;
for (const q of queries) await warm.callTool({ name: 'search_products', arguments: q });
await warm.close();

// Cart setup: in-stock SKUs, one fresh cart per add_to_cart call, one filled cart for get_cart.
const setup = (await connect()).client;
const inStock = (
  (await setup.callTool({ name: 'search_products', arguments: { limit: 20, sort: 'price_asc' } }))
    .structuredContent as { items: Array<{ sku: string }> }
).items.map((p) => p.sku);
const cartIds: string[] = [];
for (let i = 0; i < N; i++) {
  const res = await setup.callTool({ name: 'create_cart', arguments: {} });
  cartIds.push((res.structuredContent as { cart_id: string }).cart_id);
}
const filled = cartIds[0];
// Checkout needs one non-empty cart per call (one pending order per cart).
const checkoutCarts: string[] = [];
for (let i = 0; i < N; i++) {
  const res = await setup.callTool({ name: 'create_cart', arguments: {} });
  const id = (res.structuredContent as { cart_id: string }).cart_id;
  await setup.callTool({
    name: 'add_to_cart',
    arguments: { cart_id: id, sku: inStock[i % inStock.length] },
  });
  checkoutCarts.push(id);
}
let lastOrder = '';
for (const sku of inStock.slice(0, 3))
  await setup.callTool({ name: 'add_to_cart', arguments: { cart_id: filled, sku } });
await setup.close();

const results = [
  await run('search_products', (i) => queries[i % queries.length]),
  await run('get_product', (i) => ({ sku: `JW-RIN-${String((i % 20) * 6 + 1).padStart(4, '0')}` })),
  await run('create_cart', () => ({})),
  await run('add_to_cart', (i) => ({
    cart_id: cartIds[i],
    sku: inStock[i % inStock.length],
    idempotency_key: `bench-${i}-${Date.now()}`,
  })),
  await run('get_cart', () => ({ cart_id: filled })),
  await run('checkout', (i) => ({
    cart_id: checkoutCarts[i],
    idempotency_key: `bench-co-${i}-${Date.now()}`,
  })),
];
{
  const c = (await connect()).client;
  const res = await c.callTool({
    name: 'checkout',
    arguments: { cart_id: checkoutCarts[0], idempotency_key: `bench-co-x-${Date.now()}` },
  });
  // cart 0 already has a pending order, so this is an error; read the id from the message
  lastOrder = (res.content as Array<{ text: string }>)[0].text.match(/[0-9a-f-]{36}/)?.[0] ?? '';
  await c.close();
}
results.push(await run('get_order_status', () => ({ order_id: lastOrder })));

// OAuth: how long a client waits for a token (client credentials, ES256 signing).
{
  const base = new URL(MCP_URL).origin;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    resource: `${base}/mcp`,
    client_id: 'demo-agent',
    client_secret: process.env.MCP_CLIENT_SECRET ?? 'dev-agent-secret-change-me',
  }).toString();
  const times: number[] = [];
  let errors = 0;
  const started = performance.now();
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    const res = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    await res.arrayBuffer();
    times.push(performance.now() - t0);
    if (!res.ok) errors++;
  }
  const wall = (performance.now() - started) / 1000;
  times.sort((a, b) => a - b);
  results.push({
    tool: 'oauth/token (client_credentials)',
    calls: times.length,
    concurrency: 1,
    errors,
    p50_ms: +pct(times, 50).toFixed(1),
    p95_ms: +pct(times, 95).toFixed(1),
    p99_ms: +pct(times, 99).toFixed(1),
    throughput_rps: +(times.length / wall).toFixed(0),
  });
}
console.table(results);
console.log(JSON.stringify({ node: process.version, platform: process.platform, results }));
