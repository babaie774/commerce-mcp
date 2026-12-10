import { runAgent } from './agent.js';
import type { AgentCase } from './eval-cases.js';
import { costUsd } from './factory.js';
import type { LlmProvider } from './llm/types.js';
import type { ToolExecutor } from './tools.js';

export interface CaseResult {
  id: string;
  prompt: string;
  passed: boolean;
  failures: string[];
  steps: number;
  tool_calls: string[];
  tool_errors: number;
  total_ms: number;
  llm_ms: number;
  tool_ms: number;
  input_tokens: number;
  output_tokens: number;
  prompt_chars: number;
  cost_usd: number | null;
  answer: string;
}

export interface EvalReport {
  provider: string;
  model: string;
  passed: number;
  total: number;
  cases: CaseResult[];
  summary: {
    task_ms_p50: number;
    task_ms_p95: number;
    tool_ms_per_task_p50: number;
    llm_ms_per_task_p50: number;
    avg_tool_calls: number;
    avg_prompt_chars: number;
    total_input_tokens: number;
    total_output_tokens: number;
    total_cost_usd: number | null;
  };
}

/** Runs every case once, checks the store state after each, and sums up time, tokens and cost. */
export async function runAgentEval(
  llm: LlmProvider,
  store: ToolExecutor,
  cases: AgentCase[],
): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const tools = c.wrapTools ? c.wrapTools(store) : store;
    let failures: string[];
    let run;
    try {
      run = await runAgent({ llm, tools, userMessage: c.prompt });
      failures = await c.check(run, store);
    } catch (e) {
      failures = [`crashed: ${(e as Error).message}`];
    }
    results.push({
      id: c.id,
      prompt: c.prompt,
      passed: failures.length === 0,
      failures,
      steps: run?.steps ?? 0,
      tool_calls: run?.toolCalls.map((t) => t.name) ?? [],
      tool_errors: run?.toolCalls.filter((t) => t.isError).length ?? 0,
      total_ms: round(run?.totalMs ?? 0),
      llm_ms: round(run?.llmMs ?? 0),
      tool_ms: round(run?.toolMs ?? 0),
      input_tokens: run?.usage.inputTokens ?? 0,
      output_tokens: run?.usage.outputTokens ?? 0,
      prompt_chars: run?.promptChars ?? 0,
      cost_usd: run ? costUsd(llm, run.usage) : null,
      answer: run?.answer ?? '',
    });
  }
  const costs = results.map((r) => r.cost_usd);
  return {
    provider: llm.name,
    model: llm.model,
    passed: results.filter((r) => r.passed).length,
    total: results.length,
    cases: results,
    summary: {
      task_ms_p50: pct(
        results.map((r) => r.total_ms),
        50,
      ),
      task_ms_p95: pct(
        results.map((r) => r.total_ms),
        95,
      ),
      tool_ms_per_task_p50: pct(
        results.map((r) => r.tool_ms),
        50,
      ),
      llm_ms_per_task_p50: pct(
        results.map((r) => r.llm_ms),
        50,
      ),
      avg_tool_calls: round(avg(results.map((r) => r.tool_calls.length))),
      avg_prompt_chars: Math.round(avg(results.map((r) => r.prompt_chars))),
      total_input_tokens: sum(results.map((r) => r.input_tokens)),
      total_output_tokens: sum(results.map((r) => r.output_tokens)),
      total_cost_usd: costs.some((c) => c === null) ? null : sum(costs as number[]),
    },
  };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);
const round = (n: number) => Math.round(n * 10) / 10;

/** Nearest-rank percentile. */
export function pct(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
