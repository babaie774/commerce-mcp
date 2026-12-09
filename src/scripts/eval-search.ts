/**
 * Search eval: 30 agent-style requests, each with a rule the result must satisfy.
 * It calls the real MCP server, so it tests HTTP + tool schemas + SQL together.
 * Usage: npm start (other terminal), then npm run eval
 */
import { generateCatalog } from '../database/seed/catalog-generator.js';
import { connect } from './mcp-client.js';

type Item = {
  sku: string;
  name: string;
  category: string;
  metal: string;
  purity: string;
  gemstone: string | null;
  price: { amount_minor: number };
  in_stock: boolean;
};
type Result = { items: Item[]; total: number; match_mode: string; next_cursor: string | null };
type Case = {
  name: string;
  args: Record<string, unknown>;
  expectError?: boolean;
  check?: (r: Result) => boolean;
};

const catalog = generateCatalog();
const inStock = catalog.filter((p) => p.stockQty > 0);
const count = (f: (p: (typeof catalog)[number]) => boolean) => inStock.filter(f).length;
const all = (f: (p: Item) => boolean) => (r: Result) => r.items.length > 0 && r.items.every(f);
const sortedAsc = (r: Result) =>
  r.items.every((p, i) => i === 0 || r.items[i - 1].price.amount_minor <= p.price.amount_minor);
const sortedDesc = (r: Result) =>
  r.items.every((p, i) => i === 0 || r.items[i - 1].price.amount_minor >= p.price.amount_minor);

const cases: Case[] = [
  {
    name: 'diamond ring',
    args: { query: 'diamond ring' },
    check: all((p) => p.category === 'ring' && p.gemstone === 'diamond'),
  },
  {
    name: 'ring under $1000 (count)',
    args: { category: 'ring', max_price: 1000, limit: 20 },
    check: (r) => r.total === count((p) => p.category === 'ring' && p.priceMinor <= 100_000),
  },
  {
    name: 'cheapest necklace first',
    args: { category: 'necklace', sort: 'price_asc' },
    check: (r) =>
      sortedAsc(r) &&
      r.items[0].price.amount_minor ===
        Math.min(...inStock.filter((p) => p.category === 'necklace').map((p) => p.priceMinor)),
  },
  {
    name: 'most expensive bracelet first',
    args: { category: 'bracelet', sort: 'price_desc' },
    check: sortedDesc,
  },
  {
    name: 'silver only',
    args: { metal: 'silver', limit: 20 },
    check: all((p) => p.metal === 'silver' && p.purity === '925'),
  },
  {
    name: 'platinum 500-3000',
    args: { metal: 'platinum', min_price: 500, max_price: 3000, limit: 20 },
    check: all(
      (p) =>
        p.metal === 'platinum' && p.price.amount_minor >= 50_000 && p.price.amount_minor <= 300_000,
    ),
  },
  { name: '18k only', args: { purity: '18k', limit: 20 }, check: all((p) => p.purity === '18k') },
  {
    // The catalog has no pearl earrings: the right answer is the any-terms fallback, clearly flagged.
    name: 'pearl earrings (none exist)',
    args: { query: 'pearl earrings' },
    check: (r) =>
      r.match_mode === 'any_terms' &&
      all((p) => p.gemstone === 'pearl' || p.category === 'earrings')(r),
  },
  {
    name: 'stemming: earring',
    args: { query: 'earring' },
    check: all((p) => p.category === 'earrings'),
  },
  {
    name: 'stemming: bracelets',
    args: { query: 'bracelets' },
    check: all((p) => p.category === 'bracelet'),
  },
  {
    name: 'rose gold words',
    args: { query: 'rose gold', limit: 20 },
    check: all((p) => p.metal === 'rose_gold'),
  },
  {
    name: 'brand search',
    args: { query: 'Northwind' },
    check: (r) => r.total === count((p) => p.brand === 'Northwind Atelier'),
  },
  {
    name: 'tag: engagement',
    args: { query: 'engagement' },
    check: all((p) => p.category === 'ring' && p.gemstone === 'diamond'),
  },
  {
    name: 'tag: gift under $500',
    args: { query: 'gift', limit: 20 },
    check: all((p) => p.price.amount_minor < 50_000),
  },
  {
    name: 'style: rope chain',
    args: { query: 'rope chain' },
    check: all((p) => p.category === 'chain' && /Rope/.test(p.name)),
  },
  { name: 'style: hoop', args: { query: 'hoop' }, check: all((p) => /Hoop/.test(p.name)) },
  {
    name: 'emerald + category filter',
    args: { query: 'emerald', category: 'pendant' },
    check: all((p) => p.gemstone === 'emerald' && p.category === 'pendant'),
  },
  {
    name: 'natural language fallback',
    args: { query: 'anniversary present for my wife, maybe a sapphire' },
    check: (r) => r.match_mode === 'any_terms' && r.items[0]?.gemstone === 'sapphire',
  },
  {
    name: 'natural language: gold chain for him',
    args: { query: 'a gold chain for my husband' },
    check: (r) => r.items[0]?.category === 'chain',
  },
  {
    name: 'no results is not an error',
    args: { query: 'zzzz qqqq' },
    check: (r) => r.total === 0 && r.items.length === 0,
  },
  { name: 'out of stock hidden by default', args: { limit: 20 }, check: all((p) => p.in_stock) },
  {
    name: 'out of stock included on request',
    args: { in_stock_only: false, limit: 1 },
    check: (r) => r.total === 120,
  },
  {
    name: 'limit respected',
    args: { limit: 4 },
    check: (r) => r.items.length === 4 && r.next_cursor !== null,
  },
  {
    name: 'quotes and minus syntax',
    args: { query: '"diamond" ring -halo' },
    check: all((p) => p.gemstone === 'diamond' && !/Halo/.test(p.name)),
  },
  {
    name: 'SQL-looking text is safe',
    args: { query: "ring'; DROP TABLE products; --" },
    check: (r) => r.total >= 0,
  },
  { name: 'unicode text is safe', args: { query: 'bague diamant 💍' }, check: (r) => r.total >= 0 },
  { name: 'error: min > max', args: { min_price: 900, max_price: 100 }, expectError: true },
  { name: 'error: unknown metal', args: { metal: 'unobtainium' }, expectError: true },
  { name: 'error: limit too high', args: { limit: 500 }, expectError: true },
  { name: 'error: bad cursor', args: { cursor: 'abc' }, expectError: true },
];

const client = (await connect()).client;
const rows: Array<{ case: string; pass: boolean; ms: number; note: string }> = [];
for (const c of cases) {
  const t0 = performance.now();
  const res = await client.callTool({ name: 'search_products', arguments: c.args });
  const ms = Math.round(performance.now() - t0);
  let pass: boolean;
  let note = '';
  if (c.expectError) {
    pass = res.isError === true;
  } else if (res.isError) {
    pass = false;
    note = JSON.stringify(res.content).slice(0, 120);
  } else {
    const r = res.structuredContent as Result;
    pass = c.check!(r);
    note = `total=${r.total} mode=${r.match_mode}`;
  }
  rows.push({ case: c.name, pass, ms, note });
}
await client.close();

console.table(rows);
const passed = rows.filter((r) => r.pass).length;
console.log(
  JSON.stringify({
    cases: rows.length,
    passed,
    pass_rate: +(passed / rows.length).toFixed(3),
    failed: rows.filter((r) => !r.pass).map((r) => r.case),
  }),
);
process.exitCode = passed === rows.length ? 0 : 1;
