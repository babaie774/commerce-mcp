import { Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { randomBytes } from 'node:crypto';
import { ENV, Env } from '../config/env.js';
import { REDIS } from '../redis/redis.module.js';
import { devClients, secretMatches, sha256, type DevClient } from './dev-clients.js';
import { ALL_SCOPES, parseScopes } from './scopes.js';
import { TokenService } from './token.service.js';

/** An error the OAuth spec names (RFC 6749 section 5.2, RFC 8707). */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  scope: string;
}

type Params = Record<string, string | undefined>;

interface PendingRequest {
  clientId: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  scopes: string[];
  resource: string;
}

const DEV_USER = 'dev-shopper-1';
const REQUEST_TTL_SECONDS = 300;
const CODE_TTL_SECONDS = 60;

/**
 * A small OAuth 2.1 authorization server for local runs, tests and the demo.
 * Grants: client_credentials (server agents) and authorization_code with PKCE S256 (browser apps).
 * No implicit grant, no password grant, no plain PKCE: OAuth 2.1 removes them.
 * Codes and pending consent requests live in Redis and are single use (GETDEL).
 * In production use AUTH_MODE=external and a real identity provider instead.
 */
@Injectable()
export class DevAuthService {
  readonly clients: Map<string, DevClient>;
  private readonly prefix: string;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly tokens: TokenService,
  ) {
    this.clients = devClients(env);
    this.prefix = `${env.REDIS_KEY_PREFIX}oauth:`;
  }

  metadata() {
    const base = this.env.PUBLIC_BASE_URL;
    return {
      issuer: this.tokens.issuer,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      jwks_uri: `${base}/oauth/jwks`,
      scopes_supported: ALL_SCOPES,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'client_credentials'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  // ---------- token endpoint ----------

  async token(authorization: string | undefined, body: Params): Promise<TokenResponse> {
    const client = this.authenticateClient(authorization, body);
    switch (body.grant_type) {
      case 'client_credentials':
        return this.clientCredentials(client, body);
      case 'authorization_code':
        return this.exchangeCode(client, body);
      default:
        throw new OAuthError(
          'unsupported_grant_type',
          'Use client_credentials or authorization_code.',
        );
    }
  }

  private authenticateClient(authorization: string | undefined, body: Params): DevClient {
    let id = body.client_id;
    let secret = body.client_secret;
    if (authorization?.startsWith('Basic ')) {
      if (secret) throw new OAuthError('invalid_request', 'Use one client authentication method.');
      const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep < 0) throw new OAuthError('invalid_client', 'Bad Basic credentials.', 401);
      try {
        id = decodeURIComponent(decoded.slice(0, sep));
        secret = decodeURIComponent(decoded.slice(sep + 1));
      } catch {
        throw new OAuthError('invalid_client', 'Bad Basic credentials.', 401);
      }
    }
    const client = id ? this.clients.get(id) : undefined;
    // Same answer for "unknown client" and "wrong secret": do not help someone guess client ids.
    const fail = () => new OAuthError('invalid_client', 'Client authentication failed.', 401);
    if (!client) {
      if (secret) sha256(secret); // keep timing similar to the known-client path
      throw fail();
    }
    if (client.secretHash) {
      if (!secret || !secretMatches(client, secret)) throw fail();
    } else if (secret) {
      throw fail(); // public clients have no secret
    }
    return client;
  }

  private async clientCredentials(client: DevClient, body: Params): Promise<TokenResponse> {
    if (client.grant !== 'client_credentials') {
      throw new OAuthError('unauthorized_client', 'This client cannot use client_credentials.');
    }
    const resource = this.checkResource(body.resource);
    const scopes = this.grantScopes(client, body.scope);
    return this.issue(client, client.id, scopes, resource);
  }

  private async exchangeCode(client: DevClient, body: Params): Promise<TokenResponse> {
    if (!body.code || !body.code_verifier || !body.redirect_uri) {
      throw new OAuthError('invalid_request', 'code, code_verifier and redirect_uri are required.');
    }
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier)) {
      throw new OAuthError(
        'invalid_request',
        'code_verifier must be 43-128 unreserved characters.',
      );
    }
    const raw = await this.redis.getdel(this.key('code', body.code));
    if (!raw) throw new OAuthError('invalid_grant', 'Code is unknown, used or expired.');
    const req = JSON.parse(raw) as PendingRequest & { subject: string };
    if (req.clientId !== client.id || req.redirectUri !== body.redirect_uri) {
      throw new OAuthError('invalid_grant', 'Code was issued to another client or redirect_uri.');
    }
    if (pkceChallenge(body.code_verifier) !== req.codeChallenge) {
      throw new OAuthError('invalid_grant', 'PKCE verification failed.');
    }
    if (body.resource && body.resource !== req.resource) {
      throw new OAuthError('invalid_target', 'resource does not match the authorization request.');
    }
    return this.issue(client, req.subject, req.scopes, req.resource);
  }

  // ---------- authorization endpoint (browser) ----------

  /**
   * Checks an authorization request. Errors before redirect_uri is trusted are thrown (shown as a
   * page, never redirected: an open redirect would let anyone bounce users to any site).
   * Later errors go back to the client's redirect_uri, like the spec says.
   */
  async startAuthorization(
    q: Params,
  ): Promise<
    | { kind: 'consent'; requestId: string; client: DevClient; scopes: string[]; resource: string }
    | { kind: 'redirect'; location: string }
  > {
    const client = q.client_id ? this.clients.get(q.client_id) : undefined;
    if (!client || client.grant !== 'authorization_code') {
      throw new OAuthError('invalid_client', 'Unknown client_id for this flow.');
    }
    if (!q.redirect_uri || !client.redirectUris.includes(q.redirect_uri)) {
      throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client.');
    }
    const back = (error: string, description: string) => ({
      kind: 'redirect' as const,
      location: this.redirectWith(q.redirect_uri!, {
        error,
        error_description: description,
        state: q.state,
      }),
    });
    if (q.response_type !== 'code')
      return back('unsupported_response_type', 'Only code is supported.');
    if (!q.code_challenge || q.code_challenge_method !== 'S256') {
      return back('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
      return back('invalid_request', 'code_challenge must be a base64url SHA-256 hash.');
    }
    let resource: string;
    let scopes: string[];
    try {
      resource = this.checkResource(q.resource);
      scopes = this.grantScopes(client, q.scope);
    } catch (e) {
      if (e instanceof OAuthError) return back(e.error, e.description);
      throw e;
    }
    const requestId = randomBytes(24).toString('base64url');
    const pending: PendingRequest = {
      clientId: client.id,
      redirectUri: q.redirect_uri,
      state: q.state,
      codeChallenge: q.code_challenge,
      scopes,
      resource,
    };
    await this.redis.set(
      this.key('req', requestId),
      JSON.stringify(pending),
      'EX',
      REQUEST_TTL_SECONDS,
    );
    return { kind: 'consent', requestId, client, scopes, resource };
  }

  /** The user pressed Allow or Deny on the consent page. Returns where to redirect the browser. */
  async decide(requestId: string | undefined, allow: boolean): Promise<string> {
    const raw = requestId ? await this.redis.getdel(this.key('req', requestId)) : null;
    if (!raw) throw new OAuthError('invalid_request', 'This sign-in request expired. Start again.');
    const req = JSON.parse(raw) as PendingRequest;
    if (!allow) {
      return this.redirectWith(req.redirectUri, {
        error: 'access_denied',
        error_description: 'The user denied access.',
        state: req.state,
      });
    }
    const code = randomBytes(32).toString('base64url');
    await this.redis.set(
      this.key('code', code),
      JSON.stringify({ ...req, subject: DEV_USER }),
      'EX',
      CODE_TTL_SECONDS,
    );
    return this.redirectWith(req.redirectUri, { code, state: req.state });
  }

  // ---------- helpers ----------

  private checkResource(resource: string | undefined): string {
    // RFC 8707: the client names the server the token is for, and the token is bound to it.
    const known = Object.values(this.tokens.resources);
    if (!resource)
      throw new OAuthError('invalid_target', `resource is required: one of ${known.join(', ')}`);
    if (!known.includes(resource)) throw new OAuthError('invalid_target', 'Unknown resource.');
    return resource;
  }

  /** requested ∩ allowed. No scope asked means "everything this client may have". */
  private grantScopes(client: DevClient, requested: string | undefined): string[] {
    const asked = requested === undefined ? [...client.allowedScopes] : parseScopes(requested);
    const unknown = asked.filter((s) => !(ALL_SCOPES as readonly string[]).includes(s));
    if (unknown.length)
      throw new OAuthError('invalid_scope', `Unknown scope: ${unknown.join(' ')}`);
    const granted = asked.filter((s) => (client.allowedScopes as readonly string[]).includes(s));
    if (!granted.length)
      throw new OAuthError(
        'invalid_scope',
        'None of the requested scopes are allowed for this client.',
      );
    return [...new Set(granted)];
  }

  private async issue(
    client: DevClient,
    subject: string,
    scopes: string[],
    resource: string,
  ): Promise<TokenResponse> {
    const { token, expiresIn } = await this.tokens.issue({
      clientId: client.id,
      subject,
      scopes,
      resource,
    });
    return {
      access_token: token,
      token_type: 'Bearer',
      expires_in: expiresIn,
      scope: scopes.join(' '),
    };
  }

  private redirectWith(uri: string, params: Params): string {
    const url = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
    url.searchParams.set('iss', this.tokens.issuer); // RFC 9207: defends against mix-up attacks
    return url.toString();
  }

  private key(kind: 'req' | 'code', id: string): string {
    // Store a hash of the code, not the code: a Redis dump does not leak usable codes.
    return `${this.prefix}${kind}:${sha256(id).toString('base64url')}`;
  }
}

export function pkceChallenge(verifier: string): string {
  return sha256(verifier).toString('base64url');
}
