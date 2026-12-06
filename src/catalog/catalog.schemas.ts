import { z } from 'zod';
import { CATEGORIES, GEMSTONES, METALS, PURITIES } from './product.entity.js';

/**
 * Input shape for product search. Shared by the MCP tool and the REST endpoint,
 * so both surfaces validate the same way. Prices are in major units (e.g. 499.99 USD)
 * because that is how agents and users talk about money.
 */
export const searchProductsShape = {
  query: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe('Free text, e.g. "diamond engagement ring" or "gold hoop earrings".'),
  category: z.enum(CATEGORIES).optional(),
  metal: z.enum(METALS).optional(),
  purity: z.enum(PURITIES).optional(),
  gemstone: z.enum(GEMSTONES).optional(),
  min_price: z.number().nonnegative().optional().describe('Minimum price in USD.'),
  max_price: z.number().positive().optional().describe('Maximum price in USD.'),
  in_stock_only: z.boolean().default(true),
  sort: z.enum(['relevance', 'price_asc', 'price_desc', 'newest']).default('relevance'),
  limit: z.number().int().min(1).max(20).default(10),
  cursor: z.string().max(100).optional().describe('next_cursor from a previous result.'),
};

export const SearchProductsInput = z
  .object(searchProductsShape)
  .refine(
    (v) => v.min_price === undefined || v.max_price === undefined || v.min_price <= v.max_price,
    {
      message: 'min_price must be <= max_price',
      path: ['min_price'],
    },
  );
export type SearchProductsInput = z.infer<typeof SearchProductsInput>;

export const getProductShape = {
  id: z.uuid().optional().describe('Product id from search results.'),
  sku: z.string().trim().max(40).optional().describe('Product SKU, e.g. JW-RIN-0001.'),
};
export const GetProductInput = z
  .object(getProductShape)
  .refine((v) => Boolean(v.id) !== Boolean(v.sku), { message: 'Give exactly one of id or sku' });
export type GetProductInput = z.infer<typeof GetProductInput>;

const price = z.object({
  amount_minor: z.number().int().describe('Price in minor units (cents).'),
  currency: z.string(),
  display: z.string().describe('Human-readable price, e.g. "$1,299.99".'),
});

export const productSummary = z.object({
  id: z.string(),
  sku: z.string(),
  name: z.string(),
  brand: z.string(),
  category: z.string(),
  metal: z.string(),
  purity: z.string(),
  gemstone: z.string().nullable(),
  price,
  in_stock: z.boolean(),
});
export type ProductSummary = z.infer<typeof productSummary>;

export const searchProductsOutputShape = {
  items: z.array(productSummary),
  total: z.number().int(),
  match_mode: z
    .enum(['none', 'all_terms', 'any_terms'])
    .describe(
      'all_terms: every word matched. any_terms: fallback, some words matched. none: no text query.',
    ),
  next_cursor: z.string().nullable(),
};
export type SearchProductsResult = {
  items: ProductSummary[];
  total: number;
  match_mode: 'none' | 'all_terms' | 'any_terms';
  next_cursor: string | null;
};

export const productDetailShape = {
  ...productSummary.shape,
  description: z.string(),
  weight_grams: z.number(),
  stock_qty: z.number().int(),
  tags: z.array(z.string()),
};
export const productDetail = z.object(productDetailShape);
export type ProductDetail = z.infer<typeof productDetail>;
