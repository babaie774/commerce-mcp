import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ToolSpec } from '../../../src/agent/llm/types.js';
import type { ToolExecutor, ToolResult } from '../../../src/agent/tools.js';
import type { TokenSource } from './tokens';

/**
 * The agent's tools over MCP (Streamable HTTP), signed in with the agent's own token.
 * The token is fetched here instead of through the SDK's OAuth discovery, because inside
 * Docker this server reaches the API at a different host than the API's public URL.
 */
export async function openMcpTools(
  mcpUrl: string,
  tokens: TokenSource,
): Promise<ToolExecutor & { close(): Promise<void> }> {
  const connect = async () => {
    const client = new Client({ name: 'commerce-mcp-web', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { authorization: `Bearer ${await tokens.get()}` } },
    });
    await client.connect(transport);
    return client;
  };
  let client: Client;
  try {
    client = await connect();
  } catch {
    // Most likely a stale token after an API restart: get a new one and try once more.
    tokens.invalidate();
    client = await connect();
  }
  return {
    async listTools(): Promise<ToolSpec[]> {
      const { tools } = await client.listTools();
      return tools.map((t) => ({
        name: t.name,
        description: t.description ?? t.title ?? t.name,
        inputSchema: t.inputSchema as Record<string, unknown>,
      }));
    },
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const res = await client.callTool({ name, arguments: args });
      const text = ((res.content ?? []) as Array<{ type: string; text?: string }>)
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n');
      return {
        text,
        isError: Boolean(res.isError),
        structured: res.structuredContent as Record<string, unknown> | undefined,
      };
    },
    close: () => client.close(),
  };
}
