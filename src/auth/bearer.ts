import type { FastifyRequest } from 'fastify';
import { InvalidTokenError, type AuthInfo, type TokenService } from './token.service.js';

export type BearerResult =
  | { ok: true; auth: AuthInfo }
  | { ok: false; status: 401; wwwAuthenticate: string; message: string };

/** RFC 9728: where clients find out how to get a token for this resource. */
export const resourceMetadataUrl = (resource: string) => {
  const u = new URL(resource);
  return `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`;
};

const quote = (s: string) => `"${s.replace(/["\\]/g, '')}"`;

export function challenge(
  resource: string,
  extra: { error?: string; description?: string; scope?: string } = {},
): string {
  const parts = [`resource_metadata=${quote(resourceMetadataUrl(resource))}`];
  if (extra.error) parts.push(`error=${quote(extra.error)}`);
  if (extra.description) parts.push(`error_description=${quote(extra.description)}`);
  if (extra.scope) parts.push(`scope=${quote(extra.scope)}`);
  return `Bearer ${parts.join(', ')}`;
}

/**
 * Reads "Authorization: Bearer <token>" and checks the token for this resource.
 * Tokens in the query string are not accepted (they end up in logs and browser history).
 */
export async function authenticate(
  req: FastifyRequest,
  tokens: TokenService,
  resource: string,
): Promise<BearerResult> {
  const header = req.headers.authorization ?? '';
  const match = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i.exec(header);
  if (!match) {
    // No token at all: no error code, just tell the client where to get one (RFC 6750 section 3).
    return {
      ok: false,
      status: 401,
      wwwAuthenticate: challenge(resource),
      message: 'Missing bearer token.',
    };
  }
  try {
    return { ok: true, auth: await tokens.verify(match[1], resource) };
  } catch (e) {
    if (!(e instanceof InvalidTokenError)) throw e;
    return {
      ok: false,
      status: 401,
      wwwAuthenticate: challenge(resource, { error: 'invalid_token', description: e.message }),
      message: e.message,
    };
  }
}
