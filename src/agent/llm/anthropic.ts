import { ChatMessage, FetchLike, LlmProvider, LlmRequest, LlmResponse, postJson } from './types.js';

/** Anthropic Messages API. Tool results go back as tool_result blocks in a user turn. */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';

  constructor(
    readonly model: string,
    private readonly opts: { apiKey: string; baseUrl?: string; fetch?: FetchLike },
  ) {}

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const base = (this.opts.baseUrl ?? 'https://api.anthropic.com').replace(/\/+$/, '');
    const json = await postJson(
      this.opts.fetch ?? fetch,
      this.name,
      `${base}/v1/messages`,
      { 'x-api-key': this.opts.apiKey, 'anthropic-version': '2023-06-01' },
      {
        model: this.model,
        system: req.system,
        max_tokens: req.maxOutputTokens ?? 1024,
        messages: toAnthropic(req.messages),
        tools: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema,
        })),
      },
      req.signal,
    );
    const blocks = (json.content ?? []) as Array<{
      type: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
    const usage = (json.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
    return {
      text: blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join(''),
      toolCalls: blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id ?? '', name: b.name ?? '', arguments: b.input ?? {} })),
      usage: { inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 },
    };
  }
}

/** Anthropic wants strict user/assistant turns, so tool results in a row become one user turn. */
export function toAnthropic(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const out: Array<{ role: string; content: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const content: Array<Record<string, unknown>> = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls ?? [])
        content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments });
      out.push({ role: 'assistant', content });
      continue;
    }
    const block =
      m.role === 'user'
        ? { type: 'text', text: m.content }
        : {
            type: 'tool_result',
            tool_use_id: m.toolCallId,
            content: m.content,
            ...(m.isError ? { is_error: true } : {}),
          };
    const last = out.at(-1);
    if (last?.role === 'user') last.content.push(block);
    else out.push({ role: 'user', content: [block] });
  }
  return out;
}
