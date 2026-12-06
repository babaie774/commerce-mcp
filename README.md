# commerce-mcp

**An MCP server that lets AI agents search, compare and (soon) buy from a custom store, with a human approval step before any money moves.**

[![CI](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml)
![status](https://img.shields.io/badge/status-MVP%20in%20progress-orange)

![Demo: an agent lists tools, searches for a diamond ring under $1,200, and opens the product](docs/demo.gif)

## Why it matters

AI shopping agents are coming, but most tools only work with Shopify. Custom stores (built on NestJS, Laravel, in-house stacks) need their own safe way to let agents browse and buy. This repo is that layer: typed MCP tools over a real catalog, and (next) carts and checkout where a human approves the exact amount.

## Results (real, measured)

| What                                                  | Result                                                     | Date / commit                                         |
| ----------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- |
| Unit + integration + e2e tests                        | **38 / 38 passed**                                         | 2026-12-07                                            |
| Line coverage                                         | **84.6%** (statements 83.5%, branches 83.8%)               | 2026-12-07                                            |
| Search eval (30 agent-style requests, real MCP calls) | **30 / 30 passed** (first run: 28 / 30, see Failure modes) | [eval JSON](docs/results/eval-search-2026-12-07.json) |
| `search_products` latency, 300 calls, 10 concurrent   | **p50 17.5 ms, p95 31.8 ms**, 0 errors                     | [bench JSON](docs/results/bench-2026-12-07.json)      |
| `get_product` latency, 300 calls, 10 concurrent       | **p50 10.5 ms, p95 16.8 ms**, 0 errors                     | same                                                  |
| LLM cost per task                                     | pending (agent demo not built yet)                         |                                                       |

Latency was measured end to end (HTTP + JSON-RPC + Postgres 16) on one 4 vCPU / 16 GB Linux VM, with client, server and database on the same machine. Your numbers will differ.

## Quick start

```bash
docker compose up --build          # Postgres + API on :3000 (migrates and seeds 120 demo products)
npm ci && npm run build
npm run demo                       # the terminal demo from the GIF
```

Without Docker: set `DATABASE_URL` (see `.env.example`), then `npm run build && npm run db:migrate && npm run db:seed && npm start`.

Connect any MCP client (Claude Desktop, Cursor, MCP Inspector) to `http://localhost:3000/mcp` (Streamable HTTP).

## Tools

| Tool                                                  | What it does                                                                                                                                                             | Read-only |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| `search_products`                                     | Free text + filters (category, metal, purity, gemstone, USD price range, stock), sort, cursor pagination. Returns `match_mode` so the agent knows if every word matched. | yes       |
| `get_product`                                         | Full product by `id` or `sku`: description, weight, stock, tags, price.                                                                                                  | yes       |
| `create_cart`, `add_to_cart`                          | _coming next_                                                                                                                                                            |           |
| `checkout` (needs human approval), `get_order_status` | _coming next_                                                                                                                                                            |           |

Every tool has a JSON Schema for input and output, returns `structuredContent` plus a short text version, and returns `isError: true` with a clear message (not a crash) when the call is wrong, so the model can fix it.

---

## Architecture

```mermaid
flowchart LR
  A[AI agent / MCP client] -- "POST /mcp (Streamable HTTP, stateless)" --> B[McpController]
  B --> C[McpServer per request]
  C --> D[catalog tools<br/>search_products, get_product]
  E[Demo store / REST client] -- "GET /api/products" --> F[CatalogController]
  D --> G[CatalogService]
  F --> G
  G --> H[(PostgreSQL 16<br/>tsvector + GIN index)]
```

- **NestJS 12 + Fastify**, TypeScript (ESM), TypeORM 1.x, PostgreSQL 16, official MCP TypeScript SDK.
- **Stateless MCP:** a new `McpServer` per request, no session in memory, so any replica can answer any call.
- **One schema, two surfaces:** the same zod schemas validate MCP tool calls and the REST API.
- Design decisions and trade-offs: [docs/DECISIONS.md](docs/DECISIONS.md).

## Search eval

`npm run eval` sends 30 agent-style requests to the running server and checks each result against a rule computed from the deterministic seed (the "oracle"). It covers filters, sorting, stemming (`earring` finds earrings), brand and tag search, natural-language fallback, quotes/minus syntax, SQL-looking and unicode input, and 4 invalid calls that must return tool errors.

## Failure modes found

- **Generated column rejected:** Postgres refused the `tsvector` generated column because `array_to_string()` is not IMMUTABLE. Fixed with a tiny IMMUTABLE wrapper function.
- **Long natural-language queries returned 0 results** with strict "all words" matching. Added an "any word" fallback, flagged with `match_mode: "any_terms"`.
- **REST `?q=` was silently ignored** (the schema field is `query`, and unknown keys were stripped). Found by a manual check, fixed with an alias and covered by a test.
- **Eval first run: 28 / 30.** Both failures were wrong expectations in my eval (the catalog has no pearl earrings and no Cuban link chains). I changed those cases to check the correct behaviour: a flagged fallback, not a fake exact match.
- **Known limits:** no typo tolerance yet; offset pagination can skip or repeat items if the catalog changes between pages; no auth yet (OAuth 2.1 is on the roadmap, so do not expose this server publicly).

## Roadmap (MVP)

- [x] Synthetic jewelry catalog (120 products, deterministic seed)
- [x] `search_products`, `get_product` over Streamable HTTP
- [x] Tests, CI, search eval, latency benchmark, demo GIF
- [ ] Carts in Redis: `create_cart`, `add_to_cart` (idempotent)
- [ ] Checkout that needs human approval of the exact amount; `get_order_status`
- [ ] OAuth 2.1 for the MCP endpoint (scopes per tool)
- [ ] Next.js demo store + demo agent (OpenAI / Anthropic / Gemini / local, plus a mock LLM mode that needs no API key)
- [ ] UCP/ACP mapping notes, rate limits

## Hire me

I'm **Alireza Babaei**, an AI-native full-stack engineer and engineering lead (TypeScript, NestJS, Next.js, PostgreSQL, Redis). I build production backends and agent infrastructure: MCP servers, tool calling, human-in-the-loop approvals, and evals.

- LinkedIn: https://www.linkedin.com/in/ali-reza-babaei
- GitHub: https://github.com/babaie774

Open to remote full-time roles and contracts.

## License

MIT
