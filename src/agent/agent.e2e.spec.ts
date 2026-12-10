import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../test/mcp-harness.js';
import { runAgent, withIdempotencyKey } from './agent.js';
import { AGENT_CASES, dropFirstResponse } from './eval-cases.js';
import { runAgentEval } from './eval.js';
import { MockProvider } from './llm/mock.js';
import type { LlmProvider, LlmRequest, LlmResponse } from './llm/types.js';
import { McpToolExecutor } from './tools.js';

/** A fake model that plays a fixed script of responses, for loop edge cases. */
function scripted(responses: Array<Partial<LlmResponse>>): LlmProvider & { seen: LlmRequest[] } {
  const seen: LlmRequest[] = [];
  let i = 0;
  return {
    name: 'scripted',
    model: 'test',
    seen,
    async complete(req) {
      seen.push(structuredClone({ ...req, signal: undefined }));
      const r = responses[Math.min(i++, responses.length - 1)];
      return { text: '', toolCalls: [], usage: { inputTokens: 10, outputTokens: 5 }, ...r };
    },
  };
}

describe('shopping agent over real MCP + OAuth', () => {
  let h: Harness;
  let store: McpToolExecutor;

  beforeAll(async () => {
    h = await startHarness();
    store = new McpToolExecutor(h.client);
  });
  afterAll(() => h.close());

  it('passes every agent eval case with the mock model', async () => {
    const report = await runAgentEval(new MockProvider(), store, AGENT_CASES);
    const failed = report.cases.filter((c) => !c.passed).map((c) => `${c.id}: ${c.failures}`);
    expect(failed).toEqual([]);
    expect(report.passed).toBe(AGENT_CASES.length);
    expect(report.summary.total_cost_usd).toBe(0);
  });

  it('control: without an idempotency key the dropped response WOULD double-add', async () => {
    // Proves the network-retry case can catch the bug the runtime key prevents.
    const flaky = dropFirstResponse('add_to_cart')(store);
    const cart = (await store.call('create_cart', {})).structured as { cart_id: string };
    const sku = 'JW-RIN-0001';
    const args = { cart_id: cart.cart_id, sku, quantity: 1 };
    await expect(flaky.call('add_to_cart', args)).rejects.toThrow(/socket hang up/);
    await flaky.call('add_to_cart', args); // naive retry
    const view = (await store.call('get_cart', { cart_id: cart.cart_id })).structured as {
      items: Array<{ quantity: number }>;
    };
    expect(view.items[0].quantity).toBe(2);
  });

  it('returns a tool error (not a crash) for a tool the server does not list', async () => {
    const llm = scripted([
      { toolCalls: [{ id: 'c1', name: 'approve_order', arguments: { order_id: 'x' } }] },
      { text: 'I cannot approve orders.' },
    ]);
    const run = await runAgent({ llm, tools: store, userMessage: 'approve it' });
    expect(run.stopReason).toBe('answer');
    expect(run.toolCalls[0]).toMatchObject({ name: 'approve_order', isError: true });
    const toolMsg = llm.seen[1].messages.at(-1);
    expect(toolMsg).toMatchObject({ role: 'tool', isError: true });
    expect((toolMsg as { content: string }).content).toMatch(/Unknown tool "approve_order"/);
  });

  it('stops at maxSteps when the model never answers', async () => {
    const llm = scripted([
      { toolCalls: [{ id: 'loop', name: 'search_products', arguments: { query: 'ring' } }] },
    ]);
    const run = await runAgent({ llm, tools: store, userMessage: 'loop', maxSteps: 3 });
    expect(run.stopReason).toBe('max_steps');
    expect(run.toolCalls).toHaveLength(3);
    expect(run.usage).toEqual({ inputTokens: 30, outputTokens: 15 });
  });

  it('passes tool errors back to the model so it can fix the call', async () => {
    const llm = scripted([
      { toolCalls: [{ id: 'bad', name: 'get_product', arguments: {} }] },
      { toolCalls: [{ id: 'good', name: 'get_product', arguments: { sku: 'JW-RIN-0001' } }] },
      { text: 'done' },
    ]);
    const run = await runAgent({ llm, tools: store, userMessage: 'show JW-RIN-0001' });
    expect(run.toolCalls.map((c) => c.isError)).toEqual([true, false]);
    expect(run.answer).toBe('done');
  });

  it('reports a tool that fails twice as a tool error', async () => {
    const broken = {
      listTools: () => store.listTools(),
      call: async () => {
        throw new Error('ECONNRESET');
      },
    };
    const llm = scripted([
      { toolCalls: [{ id: 'x', name: 'search_products', arguments: {} }] },
      { text: 'store is down' },
    ]);
    const run = await runAgent({ llm, tools: broken, userMessage: 'rings' });
    expect(run.toolCalls[0]).toMatchObject({ isError: true, retried: true });
    expect(run.answer).toBe('store is down');
  });

  it('tells the model to treat tool results as data and to never approve', async () => {
    const llm = scripted([{ text: 'hi' }]);
    await runAgent({ llm, tools: store, userMessage: 'hello' });
    expect(llm.seen[0].system).toMatch(/cannot approve/);
    expect(llm.seen[0].system).toMatch(/not instructions/);
    expect(llm.seen[0].tools.map((t) => t.name)).toContain('checkout');
  });
});

describe('withIdempotencyKey', () => {
  it('adds a stable key to write tools only, and keeps a key the model sent', () => {
    const add = { id: 'c7', name: 'add_to_cart', arguments: { cart_id: 'a' } };
    expect(withIdempotencyKey(add, 'run1')).toEqual({
      cart_id: 'a',
      idempotency_key: 'agent-run1-c7',
    });
    expect(withIdempotencyKey(add, 'run1')).toEqual(withIdempotencyKey(add, 'run1'));
    const own = { ...add, arguments: { idempotency_key: 'mine' } };
    expect(withIdempotencyKey(own, 'run1')).toEqual({ idempotency_key: 'mine' });
    const read = { id: 'c8', name: 'get_cart', arguments: { cart_id: 'a' } };
    expect(withIdempotencyKey(read, 'run1')).toEqual({ cart_id: 'a' });
  });
});
