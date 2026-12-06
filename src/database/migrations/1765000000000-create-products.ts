import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProducts1765000000000 implements MigrationInterface {
  name = 'CreateProducts1765000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
    // array_to_string() is only STABLE, and generated columns need IMMUTABLE functions.
    // Joining text[] with a fixed separator does not depend on settings, so this wrapper is safe.
    await q.query(`
      CREATE OR REPLACE FUNCTION tags_to_text(text[]) RETURNS text
      LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string($1, ' ') $$`);
    await q.query(`
      CREATE TABLE products (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        sku text NOT NULL,
        name text NOT NULL,
        description text NOT NULL,
        brand text NOT NULL,
        category text NOT NULL CHECK (category IN ('ring','necklace','bracelet','earrings','pendant','chain')),
        metal text NOT NULL CHECK (metal IN ('yellow_gold','white_gold','rose_gold','silver','platinum')),
        purity text NOT NULL CHECK (purity IN ('14k','18k','22k','925','950')),
        gemstone text NULL CHECK (gemstone IN ('diamond','sapphire','emerald','ruby','pearl')),
        weight_grams numeric(8,2) NOT NULL CHECK (weight_grams > 0),
        price_minor integer NOT NULL CHECK (price_minor >= 0),
        currency char(3) NOT NULL DEFAULT 'USD',
        stock_qty integer NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
        tags text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        search_vector tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
          setweight(to_tsvector('english',
            coalesce(brand, '') || ' ' || category || ' ' || replace(metal, '_', ' ') || ' ' ||
            coalesce(gemstone, '') || ' ' || tags_to_text(tags)), 'B') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'C')
        ) STORED
      )`);
    await q.query(`CREATE UNIQUE INDEX products_sku_uq ON products (sku)`);
    await q.query(`CREATE INDEX products_search_idx ON products USING GIN (search_vector)`);
    // Most agent queries filter by category and a price range; this index serves both.
    await q.query(`CREATE INDEX products_category_price_idx ON products (category, price_minor)`);
    await q.query(`CREATE INDEX products_price_idx ON products (price_minor)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS products`);
    await q.query(`DROP FUNCTION IF EXISTS tags_to_text(text[])`);
  }
}
