/**
 * Terminal demo: what an AI agent does with this server, step by step.
 * Run the server first (npm start), then: npm run demo
 */
import { connect } from './mcp-client.js';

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

const client = await connect();
console.log(`${c.bold}Agent connected to commerce-mcp${c.reset}\n`);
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

console.log(`\n${c.cyan}> get_product${c.reset} {"sku":"JW-XXX-9999"}`);
const missing = await client.callTool({ name: 'get_product', arguments: { sku: 'JW-XXX-9999' } });
console.log(
  `  isError=${missing.isError} ${c.dim}${(missing.content as Array<{ text: string }>)[0].text}${c.reset}`,
);
await sleep(pause);

console.log(
  `\n${c.bold}Next: create_cart and checkout with human approval (coming soon)${c.reset}`,
);
await client.close();
