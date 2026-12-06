import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export async function connect(
  url = process.env.MCP_URL ?? 'http://localhost:3000/mcp',
): Promise<Client> {
  const client = new Client({ name: 'commerce-mcp-scripts', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}
