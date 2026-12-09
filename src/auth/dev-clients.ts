import { createHash, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config/env.js';
import { MCP_SCOPES, SCOPES, type Scope } from './scopes.js';

export interface DevClient {
  id: string;
  /** sha256 of the secret. Public clients (browser apps) have none and must use PKCE. */
  secretHash?: Buffer;
  grant: 'client_credentials' | 'authorization_code';
  /** The most this client can ever get. A token gets (requested ∩ allowed). */
  allowedScopes: readonly Scope[];
  redirectUris: readonly string[];
}

/**
 * Pre-registered clients of the dev authorization server:
 * - demo-agent: a server-side AI agent (client credentials). Can browse, fill carts, check out.
 * - demo-approver: the store owner's back office. Can approve or reject orders, nothing else.
 * - demo-web: a browser app acting for a signed-in shopper (authorization code + PKCE).
 * The agent and the approver are separate clients on purpose: the agent can never hold
 * orders:approve, so it cannot approve its own checkout even if it is prompt-injected.
 */
export function devClients(env: Env): Map<string, DevClient> {
  const list: DevClient[] = [
    {
      id: 'demo-agent',
      secretHash: sha256(env.DEV_AGENT_CLIENT_SECRET),
      grant: 'client_credentials',
      allowedScopes: MCP_SCOPES,
      redirectUris: [],
    },
    {
      id: 'demo-approver',
      secretHash: sha256(env.DEV_APPROVER_CLIENT_SECRET),
      grant: 'client_credentials',
      allowedScopes: [SCOPES.ordersApprove, SCOPES.ordersRead],
      redirectUris: [],
    },
    {
      id: 'demo-web',
      grant: 'authorization_code',
      allowedScopes: MCP_SCOPES,
      redirectUris: env.DEV_WEB_REDIRECT_URIS.split(',')
        .map((u) => u.trim())
        .filter(Boolean),
    },
  ];
  return new Map(list.map((c) => [c.id, c]));
}

/** Constant-time check: compares fixed-length hashes, so timing leaks nothing about the secret. */
export function secretMatches(client: DevClient, secret: string): boolean {
  return !!client.secretHash && timingSafeEqual(sha256(secret), client.secretHash);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest();
