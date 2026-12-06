import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataSourceOptions } from '../database/data-source.js';
import { generateCatalog } from '../database/seed/catalog-generator.js';
import { TEST_DATABASE_URL } from '../test/test-env.js';
import { SearchProductsInput } from './catalog.schemas.js';
import { CatalogModule } from './catalog.module.js';
import { CatalogService } from './catalog.service.js';
import { InvalidCursorError } from './cursor.js';

// The seed is deterministic, so we can compute expected answers in plain JS (the "oracle")
// and check that the SQL returns the same thing.
const catalog = generateCatalog();
const search = (input: Partial<SearchProductsInput>) => SearchProductsInput.parse(input);

describe('CatalogService (Postgres)', () => {
  let service: CatalogService;
  let ds: DataSource;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [TypeOrmModule.forRoot(dataSourceOptions(TEST_DATABASE_URL)), CatalogModule],
    }).compile();
    service = mod.get(CatalogService);
    ds = mod.get(DataSource);
  });

  afterAll(async () => {
    await ds.destroy();
  });

  it('filters by category, price range and stock exactly like the oracle', async () => {
    const expected = catalog.filter(
      (p) => p.category === 'ring' && p.priceMinor <= 100_000 && p.stockQty > 0,
    );
    const res = await service.search(search({ category: 'ring', max_price: 1000, limit: 20 }));
    expect(res.total).toBe(expected.length);
    expect(res.items.every((p) => p.category === 'ring' && p.price.amount_minor <= 100_000)).toBe(
      true,
    );
    expect(res.items.every((p) => p.in_stock)).toBe(true);
  });

  it('includes out-of-stock items only when asked', async () => {
    const all = await service.search(search({ in_stock_only: false, limit: 1 }));
    const inStock = await service.search(search({ limit: 1 }));
    expect(all.total).toBe(120);
    expect(inStock.total).toBe(catalog.filter((p) => p.stockQty > 0).length);
  });

  it('sorts by price ascending and descending', async () => {
    const asc = await service.search(
      search({ category: 'necklace', sort: 'price_asc', limit: 20 }),
    );
    const prices = asc.items.map((p) => p.price.amount_minor);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    const desc = await service.search(
      search({ category: 'necklace', sort: 'price_desc', limit: 1 }),
    );
    const max = Math.max(
      ...catalog
        .filter((p) => p.category === 'necklace' && p.stockQty > 0)
        .map((p) => p.priceMinor),
    );
    expect(desc.items[0].price.amount_minor).toBe(max);
  });

  it('full-text search finds products by name words, all terms first', async () => {
    const res = await service.search(search({ query: 'diamond ring', limit: 20 }));
    expect(res.match_mode).toBe('all_terms');
    expect(res.total).toBeGreaterThan(0);
    for (const p of res.items) {
      expect(p.category).toBe('ring');
      expect(p.gemstone).toBe('diamond');
    }
  });

  it('matches stemmed words (earring -> earrings)', async () => {
    const res = await service.search(search({ query: 'earring', limit: 5 }));
    expect(res.total).toBeGreaterThan(0);
    expect(res.items.every((p) => p.category === 'earrings')).toBe(true);
  });

  it('falls back to any-term match for long natural-language queries', async () => {
    const res = await service.search(
      search({ query: 'anniversary present for my wife, maybe a sapphire', limit: 5 }),
    );
    expect(res.match_mode).toBe('any_terms');
    expect(res.total).toBeGreaterThan(0);
    expect(res.items[0].gemstone).toBe('sapphire');
  });

  it('returns zero results (not an error) when nothing can match', async () => {
    const res = await service.search(search({ query: 'zzzz qqqq' }));
    expect(res).toMatchObject({ total: 0, items: [], next_cursor: null });
  });

  it('treats SQL-looking input as plain text', async () => {
    const res = await service.search(search({ query: "ring'; DROP TABLE products; --" }));
    expect(res.total).toBeGreaterThanOrEqual(0);
    const still = await service.search(search({ in_stock_only: false, limit: 1 }));
    expect(still.total).toBe(120);
  });

  it('paginates with cursors without repeats or gaps', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let total: number;
    do {
      const page = await service.search(
        search({ category: 'bracelet', sort: 'price_asc', limit: 7, cursor }),
      );
      total = page.total;
      seen.push(...page.items.map((p) => p.sku));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
  });

  it('rejects a cursor reused with other filters', async () => {
    const page = await service.search(search({ category: 'ring', limit: 2 }));
    await expect(
      service.search(search({ category: 'chain', limit: 2, cursor: page.next_cursor! })),
    ).rejects.toThrow(InvalidCursorError);
  });

  it('gets a product by sku and by id', async () => {
    const bySku = await service.get({ sku: 'JW-RIN-0001' });
    expect(bySku?.name).toBe(catalog[0].name);
    expect(bySku?.weight_grams).toBe(Number(catalog[0].weightGrams));
    const byId = await service.get({ id: bySku!.id });
    expect(byId).toEqual(bySku);
    expect(await service.get({ sku: 'NOPE-1' })).toBeNull();
  });
});
