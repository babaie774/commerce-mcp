import { z } from 'zod';

/** Same rule as the API: 8-100 chars of letters, digits, _ - : . */
export const IdempotencyKey = z.string().regex(/^[A-Za-z0-9_\-:.]{8,100}$/);

export const AddToCartBody = z.object({
  product_id: z.uuid(),
  quantity: z.number().int().min(1).max(10).default(1),
  idempotency_key: IdempotencyKey,
});

export const UpdateCartBody = z.object({
  product_id: z.uuid(),
  quantity: z.number().int().min(0).max(10),
});

export const CheckoutBody = z.object({ idempotency_key: IdempotencyKey });

/**
 * What the human decides. Approve repeats the exact total they saw, so the API can refuse
 * if the order changed in the meantime.
 */
export const DecisionBody = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('approve'),
    amount_minor: z.number().int().min(1),
    currency: z.string().regex(/^[A-Za-z]{3}$/),
  }),
  z.object({
    decision: z.literal('reject'),
    reason: z.string().trim().max(200).optional(),
  }),
]);

export const ChatBody = z.object({
  message: z.string().trim().min(1).max(500),
  /** Earlier turns, text only. Tool results never come from the browser. */
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(2000) }))
    .max(12)
    .default([]),
});
export type ChatBody = z.infer<typeof ChatBody>;

export const SearchQuery = z.object({
  q: z.string().trim().max(200).optional(),
  category: z.enum(['ring', 'necklace', 'bracelet', 'earrings', 'pendant', 'chain']).optional(),
  max_price: z.coerce.number().positive().max(1_000_000).optional(),
  sort: z.enum(['relevance', 'price_asc', 'price_desc', 'newest']).optional(),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

/** Parses page search params leniently: a bad field is dropped, not an error page. */
export function parseSearchQuery(raw: Record<string, string | string[] | undefined>): SearchQuery {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(SearchQuery.shape) as Array<keyof SearchQuery>) {
    const v = raw[key];
    const value = Array.isArray(v) ? v[0] : v;
    if (value === undefined || value === '') continue;
    const field = SearchQuery.shape[key].safeParse(value);
    if (field.success) out[key] = field.data;
  }
  return out as SearchQuery;
}

export const isUuid = (v: string | undefined | null): v is string =>
  typeof v === 'string' && z.uuid().safeParse(v).success;

export function invalid(error: z.ZodError) {
  return { status: 400, body: { code: 'bad_request', message: z.prettifyError(error) } };
}
