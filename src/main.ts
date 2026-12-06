import { createApp } from './app.factory.js';
import { loadEnv } from './config/env.js';

const env = loadEnv();
const app = await createApp(env);
await app.listen(env.PORT, '0.0.0.0');
console.log(`commerce-mcp listening on http://localhost:${env.PORT} (MCP endpoint: POST /mcp)`);
