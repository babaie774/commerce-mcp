import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ClientCredentialsProvider } from '@modelcontextprotocol/sdk/client/auth-extensions.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createServer } from 'node:net';
import { createApp } from '../app.factory.js';
import { MCP_SCOPES } from '../auth/scopes.js';
import { TokenService } from '../auth/token.service.js';
import { DEV_AGENT_SECRET, DEV_APPROVER_SECRET } from '../config/env.js';
import { testEnv } from './test-env.js';

export interface Harness {
  app: NestFastifyApplication;
  baseUrl: string;
  /** MCP client signed in as demo-agent through the real OAuth discovery flow. */
  client: Client;
  /** Opens another MCP client, e.g. with fewer scopes. */
  connect(opts?: { scope?: string; clientId?: string; secret?: string }): Promise<Client>;
  /** Gets a raw access token from the dev authorization server. sub = the client id. */
  token(opts: {
    clientId: 'demo-agent' | 'demo-approver';
    resource: 'mcp' | 'api';
    scope?: string;
  }): Promise<string>;
  /** Headers with a demo-approver token for the REST approve/reject endpoints. */
  approver(): Promise<Record<string, string>>;
  /** Headers with a demo-agent token for the REST API (same user as `client`). */
  agentApi(scope?: string): Promise<Record<string, string>>;
  /**
   * A token for another user (`sub`), signed by the app's own dev key, with all MCP scopes.
   * The dev server signs in only one browser user, so tests mint other users directly.
   */
  userToken(subject: string, resource: 'mcp' | 'api'): Promise<string>;
  /** MCP client that sends this exact token (no OAuth discovery). */
  connectWithToken(token: string): Promise<Client>;
  close(): Promise<void>;
}

const SECRETS = { 'demo-agent': DEV_AGENT_SECRET, 'demo-approver': DEV_APPROVER_SECRET };

/**
 * Boots the real app on a free port and connects a real MCP client over Streamable HTTP.
 * The client starts with no token: it gets a 401, reads the protected resource metadata,
 * finds the authorization server and gets a token with client credentials, like any MCP client.
 */
export async function startHarness(overrides: Record<string, string> = {}): Promise<Harness> {
  // The resource URL (token audience) must equal the URL the client talks to,
  // so pick the port first and tell the app its public URL.
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const app = await createApp(testEnv({ PUBLIC_BASE_URL: baseUrl, ...overrides }), {
    logger: false,
  });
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

  const connectWithToken: Harness['connectWithToken'] = async (bearer) => {
    const client = new Client({ name: 'test-raw-token', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${bearer}` } },
      }),
    );
    clients.push(client);
    return client;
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
    async agentApi(scope?: string) {
      return {
        authorization: `Bearer ${await token({ clientId: 'demo-agent', resource: 'api', scope })}`,
      };
    },
    async userToken(subject, resource) {
      const issued = await app.get(TokenService).issue({
        clientId: 'demo-web',
        subject,
        scopes: [...MCP_SCOPES],
        resource: `${baseUrl}/${resource}`,
      });
      return issued.token;
    },
    connectWithToken,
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
