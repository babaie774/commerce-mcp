import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../test/mcp-harness.js';

type Structured = Record<string, unknown> & {
  items?: Array<{ id: string; sku: string; price: { amount_minor: number } }>;
};

describe('MCP server over Streamable HTTP (real client)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('identifies itself and lists all tools; catalog tools are read-only', async () => {
    expect(h.client.getServerVersion()).toMatchObject({ name: 'commerce-mcp' });
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_to_cart',
      'checkout',
      'create_cart',
      'get_cart',
      'get_order_status',
      'get_product',
      'search_products',
      'update_cart_item',
    ]);
    for (const t of tools.filter((t) => ['get_product', 'search_products'].includes(t.name))) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type).toBe('object');
    }
  });

  it('search_products returns structured content and a text summary', async () => {
    const res = await h.client.callTool({
      name: 'search_products',
      arguments: { query: 'gold ring', max_price: 2000, sort: 'price_asc', limit: 5 },
    });
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as Structured;
    expect(data.items!.length).toBeGreaterThan(0);
    expect(data.items!.every((p) => p.price.amount_minor <= 200_000)).toBe(true);
    const text = (res.content as Array<{ type: string; text: string }>)[0].text;
    expect(text).toMatch(/products matched/);
  });

  it('search -> get_product flow works with the id from results', async () => {
    const found = await h.client.callTool({
      name: 'search_products',
      arguments: { query: 'pearl', limit: 1 },
    });
    const first = (found.structuredContent as Structured).items![0];
    const detail = await h.client.callTool({ name: 'get_product', arguments: { id: first.id } });
    expect(detail.isError).toBeFalsy();
    expect(detail.structuredContent).toMatchObject({ id: first.id, sku: first.sku });
  });

  it('returns a tool error (not a crash) for a missing product', async () => {
    const res = await h.client.callTool({ name: 'get_product', arguments: { sku: 'JW-XXX-9999' } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('Product not found');
  });

  it('returns a tool error when both id and sku are missing', async () => {
    const res = await h.client.callTool({ name: 'get_product', arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('exactly one of id or sku');
  });

  it('returns a tool error for min_price > max_price and for bad enums', async () => {
    const range = await h.client.callTool({
      name: 'search_products',
      arguments: { min_price: 900, max_price: 100 },
    });
    expect(range.isError).toBe(true);
    const badEnum = await h.client.callTool({
      name: 'search_products',
      arguments: { metal: 'unobtainium' },
    });
    expect(badEnum.isError).toBe(true);
  });

  it('rejects GET on /mcp with 405 (stateless server, no SSE stream)', async () => {
    const res = await fetch(`${h.baseUrl}/mcp`);
    expect(res.status).toBe(405);
  });
});
