import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ClientCredentialsProvider } from '@modelcontextprotocol/sdk/client/auth-extensions.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createServer } from 'node:net';
import { createApp } from '../app.factory.js';
import { DEV_AGENT_SECRET, DEV_APPROVER_SECRET } from '../config/env.js';
import { testEnv } from './test-env.js';

export interface Harness {
  app: NestFastifyApplication;
  baseUrl: string;
  /** MCP client signed in as demo-agent through the real OAuth discovery flow. */
  client: Client;
  /** Opens another MCP client, e.g. with fewer scopes. */
  connect(opts?: { scope?: string; clientId?: string; secret?: string }): Promise<Client>;
  /** Gets a raw access token from the dev authorization server. */
  token(opts: {
    clientId: 'demo-agent' | 'demo-approver';
    resource: 'mcp' | 'api';
    scope?: string;
  }): Promise<string>;
  /** Headers with a demo-approver token for the REST approve/reject endpoints. */
  approver(): Promise<Record<string, string>>;
  close(): Promise<void>;
}

const SECRETS = { 'demo-agent': DEV_AGENT_SECRET, 'demo-approver': DEV_APPROVER_SECRET };

/**
 * Boots the real app on a free port and connects a real MCP client over Streamable HTTP.
 * The client starts with no token: it gets a 401, reads the protected resource metadata,
 * finds the authorization server and gets a token with client credentials, like any MCP client.
 */
export async function startHarness(): Promise<Harness> {
  // The resource URL (token audience) must equal the URL the client talks to,
  // so pick the port first and tell the app its public URL.
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const app = await createApp(testEnv({ PUBLIC_BASE_URL: baseUrl }), { logger: false });
  await app.listen(port, '127.0.0.1');
  const clients: Client[] = [];

  const connect: Harness['connect'] = async (opts = {}) => {
    const clientId = opts.clientId ?? 'demo-agent';
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    const authProvider = new ClientCredentialsProvider({
      clientId,
      clientSecret: opts.secret ?? SECRETS[clientId as keyof typeof SECRETS] ?? '',
      expectedIssuer: baseUrl,
      scope: opts.scope,
    });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { authProvider }),
    );
    clients.push(client);
    return client;
  };

  const token: Harness['token'] = async ({ clientId, resource, scope }) => {
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${clientId}:${SECRETS[clientId]}`).toString('base64')}`,
      },
      payload: new URLSearchParams({
        grant_type: 'client_credentials',
        resource: `${baseUrl}/${resource}`,
        ...(scope ? { scope } : {}),
      }).toString(),
    });
    if (res.statusCode !== 200) throw new Error(`token request failed: ${res.body}`);
    return res.json().access_token as string;
  };

  const client = await connect();
  return {
    app,
    baseUrl,
    client,
    connect,
    token,
    async approver() {
      return {
        authorization: `Bearer ${await token({ clientId: 'demo-approver', resource: 'api' })}`,
      };
    },
    async close() {
      await Promise.all(clients.map((c) => c.close()));
      await app.close();
    },
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}
