import { DataSource } from 'typeorm';
import { Product } from '../../catalog/product.entity.js';
import { generateCatalog } from './catalog-generator.js';

/** Idempotent: upserts by SKU, so running it twice does not duplicate rows. */
export async function seedCatalog(ds: DataSource, count = 120): Promise<number> {
  const rows = generateCatalog(count);
  await ds
    .createQueryBuilder()
    .insert()
    .into(Product)
    .values(rows)
    .orUpdate(
      [
        'name',
        'description',
        'brand',
        'category',
        'metal',
        'purity',
        'gemstone',
        'weight_grams',
        'price_minor',
        'currency',
        'stock_qty',
        'tags',
      ],
      ['sku'],
    )
    .execute();
  return rows.length;
}
