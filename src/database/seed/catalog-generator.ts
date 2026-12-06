import {
  CATEGORIES,
  Category,
  Gemstone,
  GEMSTONES,
  Metal,
  METALS,
  Purity,
} from '../../catalog/product.entity.js';

/** Synthetic, deterministic jewelry catalog. Same seed => same catalog, so tests and evals are stable. */
export interface SeedProduct {
  sku: string;
  name: string;
  description: string;
  brand: string;
  category: Category;
  metal: Metal;
  purity: Purity;
  gemstone: Gemstone | null;
  weightGrams: string;
  priceMinor: number;
  currency: string;
  stockQty: number;
  tags: string[];
}

const BRANDS = [
  'Northwind Atelier',
  'Harbor & Vale',
  'Lumen Goldsmiths',
  'Cedar Line Jewelry',
  'Silverleaf Studio',
  'Brightwater Co.',
];

const STYLES: Record<Category, string[]> = {
  ring: ['Solitaire', 'Signet', 'Eternity Band', 'Stacking', 'Halo', 'Cocktail'],
  necklace: ['Tennis', 'Lariat', 'Collar', 'Station', 'Bar'],
  bracelet: ['Cuff', 'Bangle', 'Link', 'Tennis', 'Charm'],
  earrings: ['Stud', 'Hoop', 'Drop', 'Huggie', 'Chandelier'],
  pendant: ['Medallion', 'Teardrop', 'Initial', 'Heart', 'Cross'],
  chain: ['Rope', 'Cuban Link', 'Box', 'Figaro', 'Snake'],
};

const ADJECTIVES = [
  'Classic',
  'Modern',
  'Vintage',
  'Minimal',
  'Bold',
  'Delicate',
  'Twisted',
  'Polished',
];

// Price per gram in USD cents, by metal+purity. Synthetic numbers, not market data.
const METAL_PURITIES: Record<Metal, Purity[]> = {
  yellow_gold: ['14k', '18k', '22k'],
  white_gold: ['14k', '18k'],
  rose_gold: ['14k', '18k'],
  silver: ['925'],
  platinum: ['950'],
};
const CENTS_PER_GRAM: Record<Purity, number> = {
  '14k': 4_200,
  '18k': 5_400,
  '22k': 6_600,
  '925': 120,
  '950': 3_600,
};
const GEM_PRICE: Record<Gemstone, number> = {
  diamond: 85_000,
  sapphire: 42_000,
  emerald: 47_000,
  ruby: 52_000,
  pearl: 9_000,
};
const WEIGHT_RANGE: Record<Category, [number, number]> = {
  ring: [2, 9],
  necklace: [4, 22],
  bracelet: [5, 30],
  earrings: [1.5, 8],
  pendant: [1.5, 7],
  chain: [3, 40],
};

/** mulberry32: tiny seeded PRNG. Good enough for test fixtures. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateCatalog(count = 120, seed = 42): SeedProduct[] {
  const rand = prng(seed);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
  const products: SeedProduct[] = [];

  for (let i = 0; i < count; i++) {
    const category = CATEGORIES[i % CATEGORIES.length];
    const metal = pick(METALS);
    const purity = pick(METAL_PURITIES[metal]);
    const style = pick(STYLES[category]);
    const adjective = pick(ADJECTIVES);
    const brand = pick(BRANDS);
    // chains rarely carry stones; other categories about 55% of the time
    const gemstone: Gemstone | null =
      category !== 'chain' && rand() < 0.55 ? pick(GEMSTONES) : null;
    const [wMin, wMax] = WEIGHT_RANGE[category];
    const weight = Math.round((wMin + rand() * (wMax - wMin)) * 100) / 100;
    const labor = 2_500 + Math.floor(rand() * 12_000);
    const raw = weight * CENTS_PER_GRAM[purity] + labor + (gemstone ? GEM_PRICE[gemstone] : 0);
    const priceMinor = Math.round(raw / 100) * 100 - 1; // ends in .99
    const stockQty = rand() < 0.15 ? 0 : 1 + Math.floor(rand() * 25);

    const metalLabel = metal.replace('_', ' ');
    const stoneLabel = gemstone ? ` ${gemstone[0].toUpperCase()}${gemstone.slice(1)}` : '';
    const catLabel =
      category === 'earrings' ? 'Earrings' : category[0].toUpperCase() + category.slice(1);
    const name = `${adjective} ${style}${stoneLabel} ${catLabel}`;
    const description =
      `${adjective} ${style.toLowerCase()} ${category} in ${purity} ${metalLabel}` +
      (gemstone ? ` set with a natural ${gemstone}` : '') +
      `. Weight ${weight.toFixed(2)} g. Made by ${brand}. Free resizing within 30 days.`;
    const tags = [style.toLowerCase(), adjective.toLowerCase(), metalLabel];
    if (priceMinor < 50_000) tags.push('gift');
    if (category === 'ring' && gemstone === 'diamond') tags.push('engagement');

    products.push({
      sku: `JW-${category.slice(0, 3).toUpperCase()}-${String(i + 1).padStart(4, '0')}`,
      name,
      description,
      brand,
      category,
      metal,
      purity,
      gemstone,
      weightGrams: weight.toFixed(2),
      priceMinor,
      currency: 'USD',
      stockQty,
      tags,
    });
  }
  return products;
}
