/**
 * Talk to the shopping agent from the terminal.
 *   npm run agent -- "Buy two sapphire pendants under $2,000"
 * Mock model by default. Real model: LLM_PROVIDER=openai|anthropic|gemini|local.
 * AGENT_DEMO_APPROVE=1 also plays the human and approves the exact total.
 */
import { runAgent } from '../agent/agent.js';
import { costUsd, providerFromEnv } from '../agent/factory.js';
import { McpToolExecutor } from '../agent/tools.js';
import { approverToken, connect, MCP_URL } from './mcp-client.js';

const c = {
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  reset: '\x1b[0m',
  bold: '\x1b[1m',
};
const ask = process.argv.slice(2).join(' ').trim() || 'Buy two sapphire pendants under $2,000';
const approve = process.env.AGENT_DEMO_APPROVE === '1';

const llm = providerFromEnv();
const { client } = await connect();
console.log(
  `${c.bold}Shopping agent${c.reset} ${c.dim}model=${llm.name}/${llm.model}, tools over MCP with an OAuth token${c.reset}`,
);
console.log(`\n${c.yellow}User:${c.reset} "${ask}"`);

const short = (v: unknown) =>
  JSON.stringify(v)
    .replace(/"idempotency_key":"[^"]+"/, '"idempotency_key":"agent-..."')
    .replace(/([0-9a-f]{8})-[0-9a-f-]{27}/g, '$1...');

const run = await runAgent({
  llm,
  tools: new McpToolExecutor(client),
  userMessage: ask,
  onEvent(e) {
    if (e.type !== 'tool' || !e.toolCall || !e.result) return;
    console.log(
      `${c.cyan}> ${e.toolCall.name}${c.reset} ${c.dim}${short(e.toolCall.arguments)}${c.reset}`,
    );
    const first = e.result.text
      .split('\n')
      .slice(0, 3)
      .map((l) => `  ${l.replace(/ id=\S+/, '').replace(/([0-9a-f]{8})-[0-9a-f-]{27}/g, '$1...')}`)
      .join('\n');
    console.log(
      `${e.result.isError ? c.red : ''}${first}${c.reset} ${c.dim}(${Math.round(e.ms)} ms${e.retried ? ', retried' : ''})${c.reset}`,
    );
  },
});
console.log(`\n${c.green}Agent:${c.reset} ${run.answer}`);
const cost = costUsd(llm, run.usage);
console.log(
  `${c.dim}${run.toolCalls.length} tool calls, ${run.steps} model steps, ${Math.round(run.totalMs)} ms total (tools ${Math.round(run.toolMs)} ms), ` +
    `tokens ${run.usage.inputTokens}/${run.usage.outputTokens}, cost ${cost === null ? 'unknown' : `$${cost.toFixed(4)}`}${c.reset}`,
);

// Optional: play the human in the store and approve the exact total.
const order = run.toolCalls.filter((t) => t.name === 'checkout').at(-1)?.structured as
  | { order_id: string; total: { amount_minor: number; currency: string; display: string } }
  | undefined;
if (approve && order) {
  const res = await fetch(`${new URL(MCP_URL).origin}/api/orders/${order.order_id}/approve`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await approverToken()}`,
    },
    body: JSON.stringify({
      amount_minor: order.total.amount_minor,
      currency: order.total.currency,
    }),
  });
  const body = (await res.json()) as { status?: string };
  console.log(
    `\n${c.yellow}Human (store app):${c.reset} approves ${order.total.display} -> ${c.green}${body.status}${c.reset}`,
  );
}
await client.close();
