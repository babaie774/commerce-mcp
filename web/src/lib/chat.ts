import { runAgent } from '../../../src/agent/agent.js';
import type { LlmProvider } from '../../../src/agent/llm/types.js';
import type { ToolExecutor } from '../../../src/agent/tools.js';
import { toErrorResult, type HandlerResult } from './http';
import { ChatBody, invalid } from './schemas';

export interface ChatStep {
  tool: string;
  ok: boolean;
  ms: number;
  /** First line of the tool's text result, for the panel's trace. */
  summary: string;
}

export interface ChatReply {
  answer: string;
  steps: ChatStep[];
  /** The cart the agent filled, so the store's cart page can show it. */
  cart_id: string | null;
  /** The order the agent created, if any. It waits for a human on the approvals page. */
  order: { order_id: string; status: string; total: string } | null;
  model: string;
  ms: number;
}

export interface ChatDeps {
  llm: LlmProvider;
  /** Opens MCP tools with the agent's own token (no orders:approve). Closed after the run. */
  openTools(): Promise<ToolExecutor & { close(): Promise<void> }>;
}

/**
 * One chat turn: runs the same agent loop as `npm run agent` against the MCP server.
 * The browser sends only text; the model, its key and the agent's token stay on this server.
 */
export async function chat(deps: ChatDeps, raw: unknown): Promise<HandlerResult<ChatReply>> {
  const body = ChatBody.safeParse(raw);
  if (!body.success) return invalid(body.error);
  let tools: Awaited<ReturnType<ChatDeps['openTools']>> | undefined;
  try {
    tools = await deps.openTools();
    const run = await runAgent({
      llm: deps.llm,
      tools,
      userMessage: body.data.message,
      history: body.data.history,
    });
    const last = (name: string) =>
      run.toolCalls.filter((t) => t.name === name && !t.isError).at(-1)?.structured;
    const cart = (last('add_to_cart') ?? last('create_cart')) as { cart_id?: string } | undefined;
    const order = last('checkout') as
      { order_id: string; status: string; total: { display: string } } | undefined;
    return {
      status: 200,
      body: {
        answer: run.answer,
        steps: run.toolCalls.map((t, i) => ({
          tool: t.name,
          ok: !t.isError,
          ms: Math.round(t.ms),
          summary: summaryOf(run.messages, i),
        })),
        cart_id: cart?.cart_id ?? null,
        order: order
          ? { order_id: order.order_id, status: order.status, total: order.total.display }
          : null,
        model: `${deps.llm.name}/${deps.llm.model}`,
        ms: Math.round(run.totalMs),
      },
    };
  } catch (e) {
    return toErrorResult(e) as HandlerResult<ChatReply>;
  } finally {
    await tools?.close().catch(() => undefined);
  }
}

/** The i-th tool message's first line, without long ids. */
function summaryOf(messages: Awaited<ReturnType<typeof runAgent>>['messages'], i: number): string {
  const toolMsgs = messages.filter((m) => m.role === 'tool');
  const text = toolMsgs[i]?.content ?? '';
  return text
    .split('\n')[0]
    .replace(/([0-9a-f]{8})-[0-9a-f-]{27}/g, '$1…')
    .slice(0, 160);
}
