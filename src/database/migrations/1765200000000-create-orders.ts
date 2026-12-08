import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOrders1765200000000 implements MigrationInterface {
  name = 'CreateOrders1765200000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        cart_id uuid NOT NULL,
        status text NOT NULL DEFAULT 'pending_approval'
          CHECK (status IN ('pending_approval','confirmed','rejected','expired','failed')),
        total_minor integer NOT NULL CHECK (total_minor > 0),
        currency char(3) NOT NULL,
        idempotency_key text NOT NULL,
        approval_expires_at timestamptz NOT NULL,
        decided_at timestamptz NULL,
        failure_reason text NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        -- A decided order must say when it was decided.
        CHECK ((status = 'pending_approval') = (decided_at IS NULL))
      )`);
    // One order per key: parallel retries of the same checkout create one order.
    await q.query(`CREATE UNIQUE INDEX orders_idempotency_key_uq ON orders (idempotency_key)`);
    // At most one order waiting for approval per cart: no double checkout with new keys.
    await q.query(
      `CREATE UNIQUE INDEX orders_one_pending_per_cart_uq ON orders (cart_id) WHERE status = 'pending_approval'`,
    );
    await q.query(`
      CREATE TABLE order_items (
        order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id uuid NOT NULL REFERENCES products(id),
        sku text NOT NULL,
        name text NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
        PRIMARY KEY (order_id, product_id)
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS order_items`);
    await q.query(`DROP TABLE IF EXISTS orders`);
  }
}
