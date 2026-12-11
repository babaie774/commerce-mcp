import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOrderOwner1765400000000 implements MigrationInterface {
  name = 'AddOrderOwner1765400000000';

  async up(q: QueryRunner): Promise<void> {
    // The `sub` of the access token that made the checkout. Only that user can read the order.
    // Orders from before this migration have no owner (NULL): no agent can read them,
    // only the approver (orders:approve) can.
    await q.query(`ALTER TABLE orders ADD COLUMN owner_sub text NULL`);
    // Idempotency keys were global; now each user has their own key space, so one user
    // cannot find (or block) another user's order by guessing a key.
    await q.query(`DROP INDEX orders_idempotency_key_uq`);
    await q.query(
      `CREATE UNIQUE INDEX orders_owner_idempotency_key_uq ON orders (owner_sub, idempotency_key)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX orders_owner_idempotency_key_uq`);
    await q.query(`CREATE UNIQUE INDEX orders_idempotency_key_uq ON orders (idempotency_key)`);
    await q.query(`ALTER TABLE orders DROP COLUMN owner_sub`);
  }
}
