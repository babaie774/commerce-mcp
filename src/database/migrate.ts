import { loadEnv } from '../config/env.js';
import { createDataSource } from './data-source.js';

const ds = createDataSource(loadEnv().DATABASE_URL);
await ds.initialize();
const ran = await ds.runMigrations({ transaction: 'each' });
console.log(`Migrations applied: ${ran.length}`);
await ds.destroy();
