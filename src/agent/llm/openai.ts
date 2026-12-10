import {
  ChatMessage,
  FetchLike,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  parseArgs,
  postJson,
} from './types.js';

/**
 * OpenAI Chat Completions. Also works for local models with an OpenAI-compatible API
 * (Ollama, vLLM, LM Studio): set baseUrl and leave apiKey empty.
 */
export class OpenAiProvider implements LlmProvider {
  readonly name: string;

  constructor(
    readonly model: string,
    private readonly opts: {
      apiKey?: string;
      baseUrl?: string;
      name?: string;
      fetch?: FetchLike;
    } = {},
  ) {
    this.name = opts.name ?? 'openai';
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const base = (this.opts.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    const headers: Record<string, string> = {};
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    const body = {
      model: this.model,
      messages: [{ role: 'system', content: req.system }, ...req.messages.map(toOpenAi)],
      tools: req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
      max_completion_tokens: req.maxOutputTokens ?? 1024,
    };
    const json = await postJson(
      this.opts.fetch ?? fetch,
      this.name,
      `${base}/chat/completions`,
      headers,
      body,
      req.signal,
    );
    const choice = (json.choices as Array<{ message: OpenAiMessage }> | undefined)?.[0];
    const msg = choice?.message ?? {};
    const usage = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
    return {
      text: typeof msg.content === 'string' ? msg.content : '',
      toolCalls: (msg.tool_calls ?? []).map((c) => ({
        id: c.id,
        name: c.function.name,
        arguments: parseArgs(c.function.arguments),
      })),
      usage: { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 },
    };
  }
}

interface OpenAiMessage {
  content?: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
}

function toOpenAi(m: ChatMessage): Record<string, unknown> {
  if (m.role === 'user') return { role: 'user', content: m.content };
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  return {
    role: 'assistant',
    content: m.content || null,
    ...(m.toolCalls?.length
      ? {
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        }
      : {}),
  };
}
