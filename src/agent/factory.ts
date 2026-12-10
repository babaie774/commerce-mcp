import { AnthropicProvider } from './llm/anthropic.js';
import { GeminiProvider } from './llm/gemini.js';
import { MockProvider } from './llm/mock.js';
import { OpenAiProvider } from './llm/openai.js';
import type { LlmProvider, Usage } from './llm/types.js';

/** Default models. Change with LLM_MODEL. */
export const DEFAULT_MODELS = {
  openai: 'gpt-5.4-mini',
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-3.5-flash',
  local: 'llama3.1',
} as const;

/**
 * Picks the provider from env. With no LLM_PROVIDER, it uses the mock, so the demo, the tests
 * and the eval run with no API key.
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const name = (env.LLM_PROVIDER ?? 'mock').toLowerCase();
  const need = (key: string) => {
    const v = env[key];
    if (!v) throw new Error(`LLM_PROVIDER=${name} needs ${key}`);
    return v;
  };
  switch (name) {
    case 'mock':
      return new MockProvider();
    case 'openai':
      return new OpenAiProvider(env.LLM_MODEL ?? DEFAULT_MODELS.openai, {
        apiKey: need('OPENAI_API_KEY'),
        baseUrl: env.OPENAI_BASE_URL,
      });
    case 'anthropic':
      return new AnthropicProvider(env.LLM_MODEL ?? DEFAULT_MODELS.anthropic, {
        apiKey: need('ANTHROPIC_API_KEY'),
      });
    case 'gemini':
      return new GeminiProvider(env.LLM_MODEL ?? DEFAULT_MODELS.gemini, {
        apiKey: need('GEMINI_API_KEY'),
      });
    case 'local':
      // Any OpenAI-compatible local server (Ollama by default). No key, no cost.
      return new OpenAiProvider(env.LLM_MODEL ?? DEFAULT_MODELS.local, {
        baseUrl: env.LOCAL_LLM_URL ?? 'http://localhost:11434/v1',
        name: 'local',
      });
    default:
      throw new Error(
        `Unknown LLM_PROVIDER "${name}". Use mock, openai, anthropic, gemini or local.`,
      );
  }
}

/**
 * Cost needs your current price list, so it is not hard-coded (prices change often):
 * set LLM_PRICE_INPUT_PER_MTOK and LLM_PRICE_OUTPUT_PER_MTOK in USD per million tokens.
 * Returns null when no price is set, and 0 for the mock and local models.
 */
export function costUsd(provider: LlmProvider, usage: Usage, env = process.env): number | null {
  if (provider.name === 'mock' || provider.name === 'local') return 0;
  const inP = Number(env.LLM_PRICE_INPUT_PER_MTOK);
  const outP = Number(env.LLM_PRICE_OUTPUT_PER_MTOK);
  if (
    !env.LLM_PRICE_INPUT_PER_MTOK ||
    !env.LLM_PRICE_OUTPUT_PER_MTOK ||
    !(inP >= 0) ||
    !(outP >= 0)
  )
    return null;
  return (usage.inputTokens * inP + usage.outputTokens * outP) / 1_000_000;
}
