import {
  ChatMessage,
  FetchLike,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  postJson,
  ToolCall,
} from './types.js';

/** Google Gemini generateContent API with function calling. */
export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';

  constructor(
    readonly model: string,
    private readonly opts: { apiKey: string; baseUrl?: string; fetch?: FetchLike },
  ) {}

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const base = (this.opts.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(
      /\/+$/,
      '',
    );
    const json = await postJson(
      this.opts.fetch ?? fetch,
      this.name,
      `${base}/models/${encodeURIComponent(this.model)}:generateContent`,
      { 'x-goog-api-key': this.opts.apiKey },
      {
        systemInstruction: { parts: [{ text: req.system }] },
        contents: toGemini(req.messages),
        tools: [
          {
            functionDeclarations: req.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: cleanSchema(t.inputSchema),
            })),
          },
        ],
        generationConfig: { maxOutputTokens: req.maxOutputTokens ?? 1024 },
      },
      req.signal,
    );
    const parts = ((json.candidates as Array<{ content?: { parts?: GeminiPart[] } }>)?.[0]?.content
      ?.parts ?? []) as GeminiPart[];
    const usage = (json.usageMetadata ?? {}) as {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
    const toolCalls: ToolCall[] = [];
    parts.forEach((p, i) => {
      if (p.functionCall)
        toolCalls.push({
          // Gemini does not always send ids; the name links the result back.
          id: p.functionCall.id ?? `gemini-${i}`,
          name: p.functionCall.name,
          arguments: p.functionCall.args ?? {},
        });
    });
    return {
      text: parts.map((p) => p.text ?? '').join(''),
      toolCalls,
      usage: {
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: usage.candidatesTokenCount ?? 0,
      },
    };
  }
}

interface GeminiPart {
  text?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
}

export function toGemini(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const out: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts: Array<Record<string, unknown>> = [];
    if (m.role === 'user') parts.push({ text: m.content });
    if (m.role === 'assistant') {
      if (m.content) parts.push({ text: m.content });
      for (const c of m.toolCalls ?? [])
        parts.push({ functionCall: { name: c.name, args: c.arguments } });
    }
    if (m.role === 'tool')
      parts.push({
        functionResponse: {
          name: m.name,
          response: m.isError ? { error: m.content } : { result: m.content },
        },
      });
    const last = out.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  }
  return out;
}

/** Gemini accepts an OpenAPI subset of JSON Schema: drop the keys it rejects. */
export function cleanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || k === 'additionalProperties' || k === '$id') continue;
    out[k] = cleanSchema(v);
  }
  return out;
}
