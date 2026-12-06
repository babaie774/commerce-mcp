import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  GetProductInput,
  ProductDetail,
  ProductSummary,
  SearchProductsInput,
  SearchProductsResult,
} from './catalog.schemas.js';
import { decodeCursor, encodeCursor, filtersKey } from './cursor.js';
import { formatMoney, toMinor } from './money.js';
import { Product } from './product.entity.js';

type MatchMode = SearchProductsResult['match_mode'];

// websearch_to_tsquery accepts user-style text ("gold -silver", quotes) and never throws on syntax.
const STRICT_TSQUERY = `websearch_to_tsquery('english', :q)`;
// :q here is already sanitized to "word | word | ..." by toOrQuery().
const ANY_TSQUERY = `to_tsquery('english', :q)`;

/** "Diamond ring, for my wife!" -> "diamond | ring | for | my | wife". Only [a-z0-9] survive. */
export function toOrQuery(text: string): string | null {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const unique = [...new Set(words)].slice(0, 12);
  return unique.length ? unique.join(' | ') : null;
}

@Injectable()
export class CatalogService {
  constructor(@InjectRepository(Product) private readonly products: Repository<Product>) {}

  async search(input: SearchProductsInput): Promise<SearchProductsResult> {
    const { cursor, limit: _limit, sort, ...filters } = input;
    const key = filtersKey({ ...filters, sort });
    const offset = cursor ? decodeCursor(cursor, key) : 0;

    if (!filters.query) return this.runSearch(input, offset, key, null, 'none');

    // First try "all words must match". Agents often send long natural-language queries
    // ("anniversary gift diamond ring for my wife") that match nothing that way,
    // so on zero results we fall back to "any word matches", ranked by relevance.
    const strict = await this.runSearch(input, offset, key, STRICT_TSQUERY, 'all_terms');
    if (strict.total > 0) return strict;
    const anyTerms = toOrQuery(filters.query);
    if (!anyTerms) return strict;
    return this.runSearch({ ...input, query: anyTerms }, offset, key, ANY_TSQUERY, 'any_terms');
  }

  private async runSearch(
    input: SearchProductsInput,
    offset: number,
    key: string,
    tsquery: string | null,
    matchMode: MatchMode,
  ): Promise<SearchProductsResult> {
    const { limit, sort, ...filters } = input;
    const qb = this.products.createQueryBuilder('p');
    if (tsquery) qb.andWhere(`p.search_vector @@ ${tsquery}`, { q: filters.query });
    if (filters.category) qb.andWhere('p.category = :category', { category: filters.category });
    if (filters.metal) qb.andWhere('p.metal = :metal', { metal: filters.metal });
    if (filters.purity) qb.andWhere('p.purity = :purity', { purity: filters.purity });
    if (filters.gemstone) qb.andWhere('p.gemstone = :gemstone', { gemstone: filters.gemstone });
    if (filters.min_price !== undefined)
      qb.andWhere('p.price_minor >= :minP', { minP: toMinor(filters.min_price) });
    if (filters.max_price !== undefined)
      qb.andWhere('p.price_minor <= :maxP', { maxP: toMinor(filters.max_price) });
    if (filters.in_stock_only) qb.andWhere('p.stock_qty > 0');

    const total = await qb.getCount();

    if (sort === 'relevance' && tsquery) {
      qb.addSelect(`ts_rank_cd(p.search_vector, ${tsquery})`, 'rank');
      qb.orderBy('rank', 'DESC');
    } else if (sort === 'price_asc') {
      qb.orderBy('p.price_minor', 'ASC');
    } else if (sort === 'price_desc') {
      qb.orderBy('p.price_minor', 'DESC');
    } else {
      qb.orderBy('p.created_at', 'DESC');
    }
    // Stable tie-breaker so pages never repeat or skip items.
    qb.addOrderBy('p.sku', 'ASC');

    const rows = await qb.offset(offset).limit(limit).getMany();
    const nextOffset = offset + rows.length;
    return {
      items: rows.map(toSummary),
      total,
      match_mode: matchMode,
      next_cursor: nextOffset < total ? encodeCursor(nextOffset, key) : null,
    };
  }

  async get(input: GetProductInput): Promise<ProductDetail | null> {
    const row = await this.products.findOne({
      where: input.id ? { id: input.id } : { sku: input.sku },
    });
    return row ? toDetail(row) : null;
  }
}

function toSummary(p: Product): ProductSummary {
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    brand: p.brand,
    category: p.category,
    metal: p.metal,
    purity: p.purity,
    gemstone: p.gemstone,
    price: {
      amount_minor: p.priceMinor,
      currency: p.currency,
      display: formatMoney(p.priceMinor, p.currency),
    },
    in_stock: p.stockQty > 0,
  };
}

function toDetail(p: Product): ProductDetail {
  return {
    ...toSummary(p),
    description: p.description,
    weight_grams: Number(p.weightGrams),
    stock_qty: p.stockQty,
    tags: p.tags,
  };
}
