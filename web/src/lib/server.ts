import 'server-only';
import { providerFromEnv } from '../../../src/agent/factory.js';
import type { ChatDeps } from './chat';
import { loadWebEnv } from './env';
import { openMcpTools } from './mcp-tools';
import { StoreApi } from './store-api';
import { TokenSource } from './tokens';

/**
 * Process-wide objects for the route handlers and server components.
 * Two OAuth clients, three token sources:
 * - the agent client, audience /mcp: the chat agent's tools.
 * - the agent client again, audience /api: the store's own cart and checkout calls. Same client,
 *   so the same subject: the cart the agent fills is the cart the page shows. The demo has no
 *   shopper login, so every visitor is this one demo shopper (the README says so).
 * - the approver client, audience /api with orders:approve: only the approvals page.
 * The agent client can never get orders:approve, whatever the audience.
 */
const env = loadWebEnv();
const tokenUrl = `${env.apiUrl}/oauth/token`;

const agentTokens = new TokenSource({
  tokenUrl,
  ...env.agent,
  resource: `${env.apiPublicUrl}/mcp`,
});
const shopperTokens = new TokenSource({
  tokenUrl,
  ...env.agent,
  resource: `${env.apiPublicUrl}/api`,
  scope: 'cart:read cart:write orders:read orders:write',
});
const approverTokens = new TokenSource({
  tokenUrl,
  ...env.approver,
  resource: `${env.apiPublicUrl}/api`,
  scope: 'orders:approve',
});

export const store = new StoreApi(env.apiUrl, { shopper: shopperTokens, approver: approverTokens });

let chatDeps: ChatDeps | undefined;
/** Built on first use, so a bad LLM_PROVIDER setting breaks the chat, not the whole store. */
export function getChatDeps(): ChatDeps {
  chatDeps ??= {
    // Empty values (e.g. LLM_MODEL= from docker compose) mean "not set".
    llm: providerFromEnv(
      Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) as NodeJS.ProcessEnv,
    ),
    openTools: () => openMcpTools(`${env.apiUrl}/mcp`, agentTokens),
  };
  return chatDeps;
}

export const CART_COOKIE = 'cart_id';
