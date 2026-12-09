import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  SignJWT,
  type CryptoKey,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from 'jose';
import { randomUUID } from 'node:crypto';
import { ENV, Env } from '../config/env.js';
import { parseScopes } from './scopes.js';

/** What a valid access token tells us. Same shape as the MCP SDK's AuthInfo. */
export interface AuthInfo {
  token: string;
  clientId: string;
  subject: string;
  scopes: string[];
  expiresAt: number;
  resource: URL;
}

export class InvalidTokenError extends Error {}

const ALG = 'ES256';

/**
 * Issues (dev mode) and checks access tokens.
 *
 * Tokens are short-lived JWTs (RFC 9068 shape). We check the signature, issuer, audience
 * (the exact resource URL, RFC 8707), expiry and the token type. A token minted for the REST API
 * cannot be replayed against /mcp, and the other way round, because the audience differs.
 */
@Injectable()
export class TokenService implements OnModuleInit {
  readonly issuer: string;
  /** Resource identifiers (token audiences) this server accepts. */
  readonly resources: { mcp: string; api: string };
  private privateKey?: CryptoKey;
  private jwks?: JSONWebKeySet;
  private getKey!: JWTVerifyGetKey;
  private readonly kid = randomUUID();

  constructor(@Inject(ENV) private readonly env: Env) {
    this.issuer = env.AUTH_MODE === 'dev' ? env.PUBLIC_BASE_URL : env.OAUTH_ISSUER!;
    this.resources = { mcp: `${env.PUBLIC_BASE_URL}/mcp`, api: `${env.PUBLIC_BASE_URL}/api` };
  }

  async onModuleInit(): Promise<void> {
    if (this.env.AUTH_MODE === 'external') {
      // jose caches the key set and refetches it when it sees an unknown kid (key rotation).
      this.getKey = createRemoteJWKSet(new URL(this.env.OAUTH_JWKS_URL!));
      return;
    }
    // Dev mode: a fresh key pair per process. Restarting the server logs every client out,
    // and two replicas would not trust each other's tokens: fine for local runs, not for prod.
    const { privateKey, publicKey } = await generateKeyPair(ALG, { extractable: true });
    this.privateKey = privateKey;
    this.jwks = {
      keys: [{ ...(await exportJWK(publicKey)), kid: this.kid, alg: ALG, use: 'sig' }],
    };
    this.getKey = createLocalJWKSet(this.jwks);
  }

  get publicJwks(): JSONWebKeySet {
    if (!this.jwks) throw new Error('JWKS is only served in AUTH_MODE=dev');
    return this.jwks;
  }

  async issue(input: {
    clientId: string;
    subject: string;
    scopes: string[];
    resource: string;
  }): Promise<{ token: string; expiresIn: number }> {
    if (!this.privateKey) throw new Error('Tokens are only issued in AUTH_MODE=dev');
    const expiresIn = this.env.ACCESS_TOKEN_TTL_SECONDS;
    const token = await new SignJWT({ client_id: input.clientId, scope: input.scopes.join(' ') })
      .setProtectedHeader({ alg: ALG, kid: this.kid, typ: 'at+jwt' })
      .setIssuer(this.issuer)
      .setSubject(input.subject)
      .setAudience(input.resource)
      .setIssuedAt()
      .setExpirationTime(`${expiresIn}s`)
      .setJti(randomUUID())
      .sign(this.privateKey);
    return { token, expiresIn };
  }

  /** Throws InvalidTokenError with a short reason. Never logs or returns the token itself. */
  async verify(token: string, resource: string): Promise<AuthInfo> {
    try {
      const { payload } = await jwtVerify(token, this.getKey, {
        issuer: this.issuer,
        audience: resource,
        algorithms: [ALG, 'RS256', 'PS256', 'EdDSA'],
        requiredClaims: ['exp', 'sub'],
        clockTolerance: 5,
        // External identity providers do not all set typ=at+jwt, so only dev mode insists on it.
        ...(this.env.AUTH_MODE === 'dev' ? { typ: 'at+jwt' } : {}),
      });
      const clientId = String(payload.client_id ?? payload.azp ?? payload.sub);
      return {
        token,
        clientId,
        subject: payload.sub!,
        // "scope" is a space-separated string in RFC 9068; some providers send "scp" as an array.
        scopes: parseScopes(payload.scope ?? payload.scp),
        expiresAt: payload.exp!,
        resource: new URL(resource),
      };
    } catch (e) {
      if (e instanceof errors.JWTExpired) throw new InvalidTokenError('token expired');
      if (e instanceof errors.JWTClaimValidationFailed) {
        throw new InvalidTokenError(`token ${e.claim} claim is not valid for this resource`);
      }
      if (e instanceof errors.JOSEError) throw new InvalidTokenError('token is not valid');
      throw e;
    }
  }
}
