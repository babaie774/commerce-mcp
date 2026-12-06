import { loadEnv } from '../config/env.js';
import { createDataSource } from './data-source.js';
import { seedCatalog } from './seed/seed-catalog.js';

const ds = createDataSource(loadEnv().DATABASE_URL);
await ds.initialize();
const n = await seedCatalog(ds);
console.log(`Seeded ${n} products`);
await ds.destroy();
