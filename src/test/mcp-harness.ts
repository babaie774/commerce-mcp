import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../app.factory.js';
import { testEnv } from './test-env.js';

export interface Harness {
  app: NestFastifyApplication;
  baseUrl: string;
  client: Client;
  close(): Promise<void>;
}

/** Boots the real app on a random port and connects a real MCP client over Streamable HTTP. */
export async function startHarness(): Promise<Harness> {
  const app = await createApp(testEnv(), { logger: false });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
  return {
    app,
    baseUrl,
    client,
    async close() {
      await client.close();
      await app.close();
    },
  };
}
