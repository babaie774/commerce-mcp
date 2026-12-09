import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { generateKeyPair, SignJWT } from 'jose';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEV_AGENT_SECRET } from '../config/env.js';
import { startHarness, type Harness } from '../test/mcp-harness.js';
import { pkceChallenge } from './dev-auth.service.js';
import { TOOL_SCOPES } from './scopes.js';
import { TokenService } from './token.service.js';

const REDIRECT = 'http://localhost:3001/callback';

describe('OAuth 2.1 for /mcp (dev authorization server, real MCP client)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const form = (url: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    h.app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      payload: new URLSearchParams(body).toString(),
    });
  const rpc = (token: string | undefined, body: object) =>
    fetch(`${h.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const toolCall = (name: string, args: object = {}) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const withToken = async (token: string) => {
    const c = new Client({ name: 'raw-token-client', version: '1.0.0' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${h.baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return c;
  };

  describe('discovery', () => {
    it('401 without a token points to the protected resource metadata', async () => {
      const res = await rpc(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe(
        `Bearer resource_metadata="${h.baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      );
    });

    it('serves RFC 9728 resource metadata and RFC 8414 server metadata', async () => {
      const prm = (await h.app.inject('/.well-known/oauth-protected-resource/mcp')).json();
      expect(prm).toMatchObject({
        resource: `${h.baseUrl}/mcp`,
        authorization_servers: [h.baseUrl],
        bearer_methods_supported: ['header'],
      });
      expect(prm.scopes_supported).not.toContain('orders:approve');
      const as = (await h.app.inject('/.well-known/oauth-authorization-server')).json();
      expect(as).toMatchObject({
        issuer: h.baseUrl,
        token_endpoint: `${h.baseUrl}/oauth/token`,
        code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code', 'client_credentials'],
      });
      const jwks = (await h.app.inject('/oauth/jwks')).json();
      expect(jwks.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256' });
      expect(jwks.keys[0].d).toBeUndefined(); // never publish the private part
    });
  });

  describe('token checks on /mcp', () => {
    it('rejects forged, expired and wrong-audience tokens with invalid_token', async () => {
      const { privateKey } = await generateKeyPair('ES256');
      const forged = await new SignJWT({ scope: 'catalog:read' })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'x' })
        .setIssuer(h.baseUrl)
        .setSubject('demo-agent')
        .setAudience(`${h.baseUrl}/mcp`)
        .setExpirationTime('5m')
        .sign(privateKey);

      const tokens = h.app.get(TokenService);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() - 2 * 3600_000);
      const expired = await tokens.issue({
        clientId: 'demo-agent',
        subject: 'demo-agent',
        scopes: ['catalog:read'],
        resource: `${h.baseUrl}/mcp`,
      });
      vi.useRealTimers();

      const apiToken = await h.token({ clientId: 'demo-agent', resource: 'api' });
      for (const [token, reason] of [
        [forged, 'not valid'],
        [expired.token, 'expired'],
        [apiToken, 'aud'],
      ] as const) {
        const res = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
        expect(res.status).toBe(401);
        const header = res.headers.get('www-authenticate')!;
        expect(header).toContain('error="invalid_token"');
        expect(header).toContain(reason);
      }
      // A token in the query string is ignored.
      const qs = await fetch(`${h.baseUrl}/mcp?access_token=${apiToken}`, { method: 'POST' });
      expect(qs.status).toBe(401);
    });
  });

  describe('scopes per tool', () => {
    it('a browse-only client can list all tools and search, but not touch carts (403 step-up)', async () => {
      const browse = await h.connect({ scope: 'catalog:read' });
      const { tools } = await browse.listTools();
      // Every tool the server registers has a scope (deny by default).
      expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_SCOPES).sort());
      const found = await browse.callTool({ name: 'search_products', arguments: { limit: 1 } });
      expect(found.isError).toBeFalsy();
      // The SDK sees 403 insufficient_scope, asks for a new token once, still lacks it, and gives up.
      await expect(browse.callTool({ name: 'create_cart', arguments: {} })).rejects.toThrow(/403/);

      const token = await h.token({
        clientId: 'demo-agent',
        resource: 'mcp',
        scope: 'catalog:read',
      });
      const res = await rpc(token, toolCall('create_cart'));
      expect(res.status).toBe(403);
      expect(res.headers.get('www-authenticate')).toContain(
        'error="insufficient_scope", scope="cart:write"',
      );
    });

    it('the agent gets every MCP scope it asks for, but never orders:approve', async () => {
      const res = await form(
        '/oauth/token',
        {
          grant_type: 'client_credentials',
          resource: `${h.baseUrl}/mcp`,
          scope: 'catalog:read orders:approve',
        },
        {
          authorization: `Basic ${Buffer.from(`demo-agent:${DEV_AGENT_SECRET}`).toString('base64')}`,
        },
      );
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.json()).toMatchObject({
        token_type: 'Bearer',
        scope: 'catalog:read',
        expires_in: 600,
      });
    });
  });

  describe('token endpoint errors', () => {
    const agent = { client_id: 'demo-agent', client_secret: DEV_AGENT_SECRET };
    const mcp = () => `${h.baseUrl}/mcp`;
    it.each([
      [
        { ...agent, client_secret: 'wrong-secret-123456', grant_type: 'client_credentials' },
        401,
        'invalid_client',
      ],
      [
        { client_id: 'nobody', client_secret: 'x', grant_type: 'client_credentials' },
        401,
        'invalid_client',
      ],
      [{ ...agent, grant_type: 'password' }, 400, 'unsupported_grant_type'],
      [{ ...agent, grant_type: 'client_credentials' }, 400, 'invalid_target'],
      [
        { ...agent, grant_type: 'client_credentials', resource: 'https://evil.example/mcp' },
        400,
        'invalid_target',
      ],
      [
        { ...agent, grant_type: 'client_credentials', resource: 'MCP', scope: 'admin:all' },
        400,
        'invalid_scope',
      ],
      [
        { client_id: 'demo-web', grant_type: 'client_credentials', resource: 'MCP' },
        400,
        'unauthorized_client',
      ],
    ])('%o -> %i %s', async (body, status, error) => {
      const b = Object.fromEntries(
        Object.entries(body).map(([k, v]) => [k, v === 'MCP' ? mcp() : v]),
      ) as Record<string, string>;
      const res = await form('/oauth/token', b);
      expect(res.statusCode).toBe(status);
      expect(res.json().error).toBe(error);
      if (status === 401) expect(res.headers['www-authenticate']).toContain('Basic');
    });
  });

  describe('authorization code + PKCE (browser client demo-web)', () => {
    const verifier = randomBytes(32).toString('base64url');
    const authorizeUrl = (over: Record<string, string> = {}) =>
      `/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: 'demo-web',
        redirect_uri: REDIRECT,
        code_challenge: pkceChallenge(verifier),
        code_challenge_method: 'S256',
        scope: 'catalog:read cart:read cart:write',
        resource: `${h.baseUrl}/mcp`,
        state: 'st-123',
        ...over,
      })}`;
    const consent = async (over: Record<string, string> = {}) => {
      const page = await h.app.inject(authorizeUrl(over));
      expect(page.statusCode).toBe(200);
      expect(page.headers['x-frame-options']).toBe('DENY');
      return /name="request_id" value="([^"]+)"/.exec(page.body)![1];
    };
    const exchange = (code: string, v = verifier) =>
      form('/oauth/token', {
        grant_type: 'authorization_code',
        client_id: 'demo-web',
        code,
        code_verifier: v,
        redirect_uri: REDIRECT,
        resource: `${h.baseUrl}/mcp`,
      });

    it('full flow: consent -> code -> token -> MCP call; the code works only once', async () => {
      const requestId = await consent();
      const back = await form('/oauth/authorize', { request_id: requestId, decision: 'allow' });
      expect(back.statusCode).toBe(302);
      const loc = new URL(back.headers.location as string);
      expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
      expect(loc.searchParams.get('state')).toBe('st-123');
      expect(loc.searchParams.get('iss')).toBe(h.baseUrl);
      const code = loc.searchParams.get('code')!;

      const tok = await exchange(code);
      expect(tok.statusCode).toBe(200);
      expect(tok.json().scope).toBe('catalog:read cart:read cart:write');
      const shopper = await withToken(tok.json().access_token);
      const cart = await shopper.callTool({ name: 'create_cart', arguments: {} });
      expect(cart.isError).toBeFalsy();
      await shopper.close();

      const replay = await exchange(code);
      expect(replay.json().error).toBe('invalid_grant');
    });

    it('wrong PKCE verifier fails, and the code is burned', async () => {
      const requestId = await consent();
      const back = await form('/oauth/authorize', { request_id: requestId, decision: 'allow' });
      const code = new URL(back.headers.location as string).searchParams.get('code')!;
      const bad = await exchange(code, randomBytes(32).toString('base64url'));
      expect(bad.json()).toMatchObject({ error: 'invalid_grant', error_description: /PKCE/ });
      expect((await exchange(code)).json().error).toBe('invalid_grant');
    });

    it('deny sends access_denied back; a consent request cannot be used twice', async () => {
      const requestId = await consent();
      const denied = await form('/oauth/authorize', { request_id: requestId, decision: 'deny' });
      expect(new URL(denied.headers.location as string).searchParams.get('error')).toBe(
        'access_denied',
      );
      const again = await form('/oauth/authorize', { request_id: requestId, decision: 'allow' });
      expect(again.statusCode).toBe(400);
    });

    it('never redirects to an unregistered redirect_uri; other errors go back to the client', async () => {
      const evil = await h.app.inject(authorizeUrl({ redirect_uri: 'https://evil.example/cb' }));
      expect(evil.statusCode).toBe(400);
      expect(evil.headers.location).toBeUndefined();
      const plain = await h.app.inject(authorizeUrl({ code_challenge_method: 'plain' }));
      expect(plain.statusCode).toBe(302);
      const err = new URL(plain.headers.location as string);
      expect(err.searchParams.get('error')).toBe('invalid_request');
      expect(err.searchParams.get('state')).toBe('st-123');
    });
  });
});
