import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ToolSpec } from './llm/types.js';

export interface ToolResult {
  text: string;
  isError: boolean;
  structured?: Record<string, unknown>;
}

/** What the agent needs from a tool source. The MCP client is one; tests can wrap it. */
export interface ToolExecutor {
  listTools(): Promise<ToolSpec[]>;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

/** Uses a connected MCP client (with its OAuth token) as the agent's tools. */
export class McpToolExecutor implements ToolExecutor {
  constructor(private readonly client: Client) {}

  async listTools(): Promise<ToolSpec[]> {
    const { tools } = await this.client.listTools();
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? t.title ?? t.name,
      inputSchema: t.inputSchema as Record<string, unknown>,
    }));
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const res = await this.client.callTool({ name, arguments: args });
    const text = ((res.content ?? []) as Array<{ type: string; text?: string }>)
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n');
    return {
      text,
      isError: Boolean(res.isError),
      structured: res.structuredContent as Record<string, unknown> | undefined,
    };
  }
}
