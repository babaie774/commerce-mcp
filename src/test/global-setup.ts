import { createDataSource } from '../database/data-source.js';
import { seedCatalog } from '../database/seed/seed-catalog.js';
import { TEST_DATABASE_URL } from './test-env.js';

/** Fresh schema + seeded catalog once per test run. Tests are read-only on the catalog. */
export default async function setup(): Promise<void> {
  const ds = createDataSource(TEST_DATABASE_URL);
  await ds.initialize();
  await ds.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await ds.runMigrations({ transaction: 'each' });
  await seedCatalog(ds);
  await ds.destroy();
}
