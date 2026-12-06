import { describe, expect, it } from 'vitest';
import { CATEGORIES, GEMSTONES, METALS, PURITIES } from '../../catalog/product.entity.js';
import { generateCatalog } from './catalog-generator.js';

describe('generateCatalog', () => {
  const catalog = generateCatalog();

  it('is deterministic for the same seed', () => {
    expect(generateCatalog()).toEqual(catalog);
    expect(generateCatalog(120, 7)).not.toEqual(catalog);
  });

  it('creates 120 products with unique SKUs', () => {
    expect(catalog).toHaveLength(120);
    expect(new Set(catalog.map((p) => p.sku)).size).toBe(120);
  });

  it('only uses allowed enum values', () => {
    for (const p of catalog) {
      expect(CATEGORIES).toContain(p.category);
      expect(METALS).toContain(p.metal);
      expect(PURITIES).toContain(p.purity);
      if (p.gemstone) expect(GEMSTONES).toContain(p.gemstone);
    }
  });

  it('keeps metal and purity consistent', () => {
    for (const p of catalog) {
      if (p.metal === 'silver') expect(p.purity).toBe('925');
      if (p.metal === 'platinum') expect(p.purity).toBe('950');
      if (p.metal.endsWith('gold')) expect(['14k', '18k', '22k']).toContain(p.purity);
    }
  });

  it('prices are positive integers in cents ending in .99', () => {
    for (const p of catalog) {
      expect(Number.isInteger(p.priceMinor)).toBe(true);
      expect(p.priceMinor).toBeGreaterThan(0);
      expect(p.priceMinor % 100).toBe(99);
    }
  });

  it('chains never have gemstones, and some products are out of stock', () => {
    expect(catalog.filter((p) => p.category === 'chain' && p.gemstone)).toHaveLength(0);
    expect(catalog.some((p) => p.stockQty === 0)).toBe(true);
  });
});
