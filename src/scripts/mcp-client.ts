import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ClientCredentialsProvider } from '@modelcontextprotocol/sdk/client/auth-extensions.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const MCP_URL = process.env.MCP_URL ?? 'http://localhost:3000/mcp';
const BASE = new URL(MCP_URL).origin;

/**
 * Connects like any OAuth-aware MCP client: the first request gets 401, the SDK reads the
 * protected resource metadata, finds the authorization server and gets a token
 * (client credentials). Defaults are the dev server's demo-agent client.
 */
export async function connect(
  opts: { scope?: string } = {},
): Promise<{ client: Client; provider: ClientCredentialsProvider }> {
  const provider = new ClientCredentialsProvider({
    clientId: process.env.MCP_CLIENT_ID ?? 'demo-agent',
    clientSecret: process.env.MCP_CLIENT_SECRET ?? 'dev-agent-secret-change-me',
    expectedIssuer: process.env.OAUTH_ISSUER ?? BASE,
    scope: opts.scope,
  });
  const client = new Client({ name: 'commerce-mcp-scripts', version: '0.2.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider }),
  );
  return { client, provider };
}

/** Token for the store owner's back office (REST approve/reject). Dev server only. */
export async function approverToken(): Promise<string> {
  const id = process.env.APPROVER_CLIENT_ID ?? 'demo-approver';
  const secret = process.env.APPROVER_CLIENT_SECRET ?? 'dev-approver-secret-change-me';
  const res = await fetch(`${BASE}/oauth/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', resource: `${BASE}/api` }),
  });
  if (!res.ok) throw new Error(`approver token: HTTP ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}
