import { AddToCartButton } from '@/components/add-to-cart';
import { metalLabel } from '@/lib/format';
import { parseSearchQuery } from '@/lib/schemas';
import { store } from '@/lib/server';
import type { SearchResult } from '@/lib/types';

const CATEGORIES = ['ring', 'necklace', 'bracelet', 'earrings', 'pendant', 'chain'];

export default async function ShopPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = parseSearchQuery(await searchParams);
  let result: SearchResult | null = null;
  let error: string | null = null;
  try {
    result = await store.search(query);
  } catch (e) {
    error = (e as Error).message;
  }

  return (
    <div className="space-y-5">
      <form className="grid gap-3 rounded-lg border border-line bg-white p-4 sm:grid-cols-[1fr_auto_auto_auto_auto]">
        <label className="sr-only" htmlFor="q">
          Search
        </label>
        <input
          id="q"
          name="q"
          defaultValue={query.q ?? ''}
          placeholder="Search: sapphire pendant, platinum ring…"
          className="rounded-md border border-line px-3 py-2"
        />
        <select
          name="category"
          defaultValue={query.category ?? ''}
          aria-label="Category"
          className="rounded-md border border-line px-2 py-2"
        >
          <option value="">All kinds</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c[0].toUpperCase() + c.slice(1)}
            </option>
          ))}
        </select>
        <input
          name="max_price"
          type="number"
          min={1}
          step={1}
          defaultValue={query.max_price ?? ''}
          placeholder="Max $"
          aria-label="Maximum price in USD"
          className="money w-28 rounded-md border border-line px-3 py-2"
        />
        <select
          name="sort"
          defaultValue={query.sort ?? 'relevance'}
          aria-label="Sort"
          className="rounded-md border border-line px-2 py-2"
        >
          <option value="relevance">Best match</option>
          <option value="price_asc">Price, low first</option>
          <option value="price_desc">Price, high first</option>
          <option value="newest">Newest</option>
        </select>
        <button className="rounded-md bg-ink px-4 py-2 font-medium text-white hover:bg-ink/90">
          Search
        </button>
      </form>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-garnet/30 bg-garnet-soft p-4 text-garnet"
        >
          Could not load products: {error}. Start the API with <code>docker compose up</code>.
        </p>
      ) : result && result.items.length === 0 ? (
        <p className="rounded-lg border border-line bg-white p-6 text-ink-soft">
          Nothing matches. Try fewer words or a higher price.
        </p>
      ) : result ? (
        <>
          <p className="text-sm text-ink-soft">
            {result.total} {result.total === 1 ? 'piece' : 'pieces'}
            {result.match_mode === 'any_terms' ? ' (no exact match, showing close ones)' : ''}
          </p>
          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-white">
            {result.items.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-serif text-lg leading-snug">{p.name}</p>
                  <p className="text-sm text-ink-soft">
                    {metalLabel(p.metal)} {p.purity}
                    {p.gemstone ? `, ${p.gemstone}` : ''}
                    <span className="ml-2 text-xs text-ink-soft/70">{p.sku}</span>
                  </p>
                </div>
                <p className="money w-28 text-right text-lg">{p.price.display}</p>
                <AddToCartButton productId={p.id} disabled={!p.in_stock} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
