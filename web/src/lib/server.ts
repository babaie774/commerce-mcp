import 'server-only';
import { providerFromEnv } from '../../../src/agent/factory.js';
import type { ChatDeps } from './chat';
import { loadWebEnv } from './env';
import { openMcpTools } from './mcp-tools';
import { StoreApi } from './store-api';
import { TokenSource } from './tokens';

/**
 * Process-wide objects for the route handlers and server components.
 * Two OAuth clients, two token sources: the agent's token is for /mcp and has no
 * orders:approve; the approver's token is for /api and is used only by the approvals page.
 */
const env = loadWebEnv();
const tokenUrl = `${env.apiUrl}/oauth/token`;

const agentTokens = new TokenSource({
  tokenUrl,
  ...env.agent,
  resource: `${env.apiPublicUrl}/mcp`,
});
const approverTokens = new TokenSource({
  tokenUrl,
  ...env.approver,
  resource: `${env.apiPublicUrl}/api`,
  scope: 'orders:approve',
});

export const store = new StoreApi(env.apiUrl, approverTokens);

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
