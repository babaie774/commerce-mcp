/**
 * Agent eval: runs the shopping agent on 10 tasks against the running server and checks the
 * real cart and order state after each one. Mock model by default (no API key).
 * Real model: LLM_PROVIDER=openai|anthropic|gemini|local (+ key, optional LLM_MODEL and prices).
 *   npm start   # in another terminal
 *   npm run eval:agent
 * EVAL_OUT=docs/results/x.json saves the full report.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AGENT_CASES } from '../agent/eval-cases.js';
import { runAgentEval } from '../agent/eval.js';
import { providerFromEnv } from '../agent/factory.js';
import { McpToolExecutor } from '../agent/tools.js';
import { connect } from './mcp-client.js';

const llm = providerFromEnv();
const { client } = await connect();
const report = await runAgentEval(llm, new McpToolExecutor(client), AGENT_CASES);
await client.close();

for (const c of report.cases)
  console.log(
    `${c.passed ? 'PASS' : 'FAIL'} ${c.id.padEnd(22)} ${String(c.tool_calls.length).padStart(2)} tools ${String(c.total_ms).padStart(7)} ms  ${c.failures.join('; ')}`,
  );
const s = report.summary;
const cost =
  s.total_cost_usd === null
    ? 'unknown (set LLM_PRICE_INPUT_PER_MTOK and LLM_PRICE_OUTPUT_PER_MTOK)'
    : `$${s.total_cost_usd.toFixed(4)}`;
console.log(`\n${report.provider}/${report.model}: ${report.passed}/${report.total} passed`);
console.log(
  `task p50 ${s.task_ms_p50} ms, p95 ${s.task_ms_p95} ms (tools p50 ${s.tool_ms_per_task_p50} ms, model p50 ${s.llm_ms_per_task_p50} ms)`,
);
console.log(
  `avg ${s.avg_tool_calls} tool calls and ${s.avg_prompt_chars} prompt chars per task; tokens in/out ${s.total_input_tokens}/${s.total_output_tokens}; cost ${cost}`,
);

const out = process.env.EVAL_OUT;
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), ...report }, null, 2));
  console.log(`saved ${out}`);
}
process.exit(report.passed === report.total ? 0 : 1);
