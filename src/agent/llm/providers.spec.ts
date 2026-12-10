import { describe, expect, it } from 'vitest';
import { costUsd, providerFromEnv } from '../factory.js';
import { AnthropicProvider, toAnthropic } from './anthropic.js';
import { cleanSchema, GeminiProvider, toGemini } from './gemini.js';
import { parseIntent, parseProducts } from './mock.js';
import { OpenAiProvider } from './openai.js';
import { ChatMessage, LlmError, LlmRequest, parseArgs } from './types.js';

/** Records the request and answers with a fixed JSON body. */
function fakeFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status });
  };
  return Object.assign(fn, { calls });
}

const history: ChatMessage[] = [
  { role: 'user', content: 'rings under $500' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 't1', name: 'search_products', arguments: { max_price: 500 } }],
  },
  { role: 'tool', toolCallId: 't1', name: 'search_products', content: '3 products' },
];
const req: LlmRequest = {
  system: 'be nice',
  messages: history,
  tools: [
    {
      name: 'search_products',
      description: 'Search',
      inputSchema: {
        $schema: 'x',
        type: 'object',
        additionalProperties: false,
        properties: { q: { type: 'string' } },
      },
    },
  ],
};

describe('OpenAI provider', () => {
  it('maps messages and tools, and parses tool calls and usage', async () => {
    const f = fakeFetch({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: 'c1', function: { name: 'get_product', arguments: '{"sku":"JW-RIN-0001"}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 120, completion_tokens: 15 },
    });
    const p = new OpenAiProvider('m1', { apiKey: 'sk-test', fetch: f });
    const res = await p.complete(req);
    expect(res.toolCalls).toEqual([
      { id: 'c1', name: 'get_product', arguments: { sku: 'JW-RIN-0001' } },
    ]);
    expect(res.usage).toEqual({ inputTokens: 120, outputTokens: 15 });
    const { url, init, body } = f.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    const msgs = body.messages as Array<Record<string, unknown>>;
    expect(msgs[0]).toEqual({ role: 'system', content: 'be nice' });
    expect(msgs[2]).toMatchObject({
      role: 'assistant',
      tool_calls: [{ id: 't1', function: { arguments: '{"max_price":500}' } }],
    });
    expect(msgs[3]).toEqual({ role: 'tool', tool_call_id: 't1', content: '3 products' });
  });

  it('works as a local OpenAI-compatible server with no key', async () => {
    const f = fakeFetch({ choices: [{ message: { content: 'hi' } }] });
    const p = providerFromEnv({ LLM_PROVIDER: 'local', LOCAL_LLM_URL: 'http://gpu:8000/v1/' });
    expect(p.name).toBe('local');
    const local = new OpenAiProvider('llama', { baseUrl: 'http://gpu:8000/v1/', fetch: f });
    expect((await local.complete(req)).text).toBe('hi');
    expect(f.calls[0].url).toBe('http://gpu:8000/v1/chat/completions');
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('throws LlmError with the status and never the key', async () => {
    const p = new OpenAiProvider('m1', {
      apiKey: 'sk-secret',
      fetch: fakeFetch({ error: 'rate limited' }, 429),
    });
    const err = await p.complete(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).status).toBe(429);
    expect((err as Error).message).not.toContain('sk-secret');
  });
});

describe('Anthropic provider', () => {
  it('sends system apart, tool_result blocks in a user turn, and parses tool_use', async () => {
    const f = fakeFetch({
      content: [
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'tu1', name: 'get_cart', input: { cart_id: 'c' } },
      ],
      usage: { input_tokens: 300, output_tokens: 40 },
    });
    const res = await new AnthropicProvider('h', { apiKey: 'k', fetch: f }).complete(req);
    expect(res.text).toBe('Let me check.');
    expect(res.toolCalls).toEqual([{ id: 'tu1', name: 'get_cart', arguments: { cart_id: 'c' } }]);
    expect(res.usage).toEqual({ inputTokens: 300, outputTokens: 40 });
    expect(f.calls[0].body.system).toBe('be nice');
    expect((f.calls[0].init.headers as Record<string, string>)['x-api-key']).toBe('k');
    expect(f.calls[0].body.tools).toEqual([
      expect.objectContaining({ name: 'search_products', input_schema: expect.any(Object) }),
    ]);
  });

  it('merges consecutive tool results into one user turn', () => {
    const out = toAnthropic([
      ...history,
      { role: 'tool', toolCallId: 't2', name: 'get_cart', content: 'err', isError: true },
    ]);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(out[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 't1', content: '3 products' },
      { type: 'tool_result', tool_use_id: 't2', content: 'err', is_error: true },
    ]);
  });
});

describe('Gemini provider', () => {
  it('maps roles to user/model, cleans the schema, and parses functionCall', async () => {
    const f = fakeFetch({
      candidates: [
        { content: { parts: [{ functionCall: { name: 'get_product', args: { sku: 'A' } } }] } },
      ],
      usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 9 },
    });
    const res = await new GeminiProvider('g', { apiKey: 'gk', fetch: f }).complete(req);
    expect(res.toolCalls).toEqual([
      { id: 'gemini-0', name: 'get_product', arguments: { sku: 'A' } },
    ]);
    expect(res.usage).toEqual({ inputTokens: 200, outputTokens: 9 });
    expect(f.calls[0].url).toContain('/models/g:generateContent');
    const decl = (f.calls[0].body.tools as Array<{ functionDeclarations: unknown[] }>)[0]
      .functionDeclarations[0] as { parameters: Record<string, unknown> };
    expect(decl.parameters).not.toHaveProperty('$schema');
    expect(decl.parameters).not.toHaveProperty('additionalProperties');
  });

  it('sends tool results as functionResponse', () => {
    const out = toGemini(history);
    expect(out.map((m) => m.role)).toEqual(['user', 'model', 'user']);
    expect(out[2].parts).toEqual([
      { functionResponse: { name: 'search_products', response: { result: '3 products' } } },
    ]);
  });

  it('cleanSchema works on nested objects and arrays', () => {
    expect(cleanSchema({ anyOf: [{ $schema: 'x', type: 'string' }] })).toEqual({
      anyOf: [{ type: 'string' }],
    });
  });
});

describe('mock model intent parser', () => {
  it('reads filters, sort, quantity and intent', () => {
    expect(parseIntent('Buy two sapphire pendants under $2,000')).toEqual({
      search: { limit: 5, category: 'pendant', gemstone: 'sapphire', max_price: 2000 },
      quantity: 2,
      wantsCart: true,
      wantsCheckout: true,
      wantsApproval: false,
    });
    const p = parseIntent('Show me the newest rose gold earrings over $100');
    expect(p.search).toMatchObject({
      category: 'earrings',
      metal: 'rose_gold',
      sort: 'newest',
      min_price: 100,
    });
    expect(p.wantsCart).toBe(false);
    expect(parseIntent('find a unicorn tiara').search.query).toBe('unicorn tiara');
    expect(parseIntent('cheapest gold chain').search).toMatchObject({
      query: 'gold',
      sort: 'price_asc',
    });
  });

  it('reads products from the search text and skips out-of-stock lines', () => {
    const id = '0e0b1f3a-1111-4222-8333-444455556666';
    const text = `2 products matched. Showing 2:\n- A Ring (JW-RIN-0001) $1,200.00 id=${id}\n- B Ring (JW-RIN-0002) $9.00 [out of stock] id=${id}`;
    expect(parseProducts(text)).toEqual([
      { name: 'A Ring', sku: 'JW-RIN-0001', price: '$1,200.00', id },
    ]);
  });
});

describe('provider factory and cost', () => {
  it('defaults to the mock and needs keys for real providers', () => {
    expect(providerFromEnv({}).name).toBe('mock');
    expect(() => providerFromEnv({ LLM_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY/);
    expect(providerFromEnv({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' }).model).toBe(
      'claude-haiku-5-5',
    );
    expect(
      providerFromEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', LLM_MODEL: 'x' }).model,
    ).toBe('x');
    expect(() => providerFromEnv({ LLM_PROVIDER: 'nope' })).toThrow(/Unknown/);
  });

  it('computes cost only when prices are set', () => {
    const p = providerFromEnv({ LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k' });
    const usage = { inputTokens: 1_000_000, outputTokens: 500_000 };
    expect(costUsd(p, usage, {})).toBeNull();
    expect(
      costUsd(p, usage, { LLM_PRICE_INPUT_PER_MTOK: '0.5', LLM_PRICE_OUTPUT_PER_MTOK: '2' }),
    ).toBe(1.5);
    expect(costUsd(providerFromEnv({}), usage, {})).toBe(0);
  });

  it('parseArgs survives bad JSON', () => {
    expect(parseArgs('{"a":1}')).toEqual({ a: 1 });
    expect(parseArgs('not json')).toEqual({});
    expect(parseArgs('[1]')).toEqual({});
    expect(parseArgs(undefined)).toEqual({});
  });
});
