# commerce-mcp

**An MCP server that lets AI agents search, fill a cart and (soon) buy from a custom store, with a human approval step before any money moves.**

[![CI](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml)
![status](https://img.shields.io/badge/status-MVP%20in%20progress-orange)

![Demo: an agent searches for a diamond ring under $1,200, adds two to a cart, retries the call safely, and hits the quantity limit](docs/demo.gif)

## Why it matters

AI shopping agents are coming, but most tools only work with Shopify. Custom stores (built on NestJS, Laravel, in-house stacks) need their own safe way to let agents browse and buy. This repo is that layer: typed MCP tools over a real catalog, carts that are safe when agents retry, and (next) checkout where a human approves the exact amount.

## Results (real, measured)

| What                                                  | Result                                                                                               | Date / commit                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Unit + integration + e2e tests                        | **60 / 60 passed** (38 on Day 1 + 22 cart tests)                                                     | 2026-12-07, Day 2                                     |
| Line coverage                                         | **89.2%** (statements 87.7%, branches 83.3%)                                                         | 2026-12-07                                            |
| Parallel safety (real Redis)                          | 50 parallel adds on stock 7 → **exactly 7 added**; 20 parallel retries with one key → **added once** | `src/carts/cart.store.spec.ts`                        |
| Search eval (30 agent-style requests, real MCP calls) | **30 / 30 passed** (first run: 28 / 30, see Failure modes)                                           | [eval JSON](docs/results/eval-search-2026-12-07.json) |
| `search_products` latency, 300 calls, 10 concurrent   | **p50 17.5 ms, p95 32.1 ms**, 0 errors                                                               | [bench JSON](docs/results/bench-2026-12-07-day2.json) |
| `get_product` latency, 300 calls, 10 concurrent       | **p50 12.3 ms, p95 19.9 ms**, 0 errors                                                               | same                                                  |
| `add_to_cart` latency (stock check + Lua write)       | **p50 16.8 ms, p95 22.6 ms**, 0 errors                                                               | same                                                  |
| `get_cart` latency (3 lines, live prices)             | **p50 12.1 ms, p95 16.4 ms**, 0 errors                                                               | same                                                  |
| `create_cart` latency                                 | **p50 9.3 ms, p95 15.6 ms**, 0 errors                                                                | same                                                  |
| LLM cost per task                                     | pending (agent demo not built yet)                                                                   |                                                       |

Latency was measured end to end (HTTP + JSON-RPC + Postgres 16) on one 4 vCPU / 16 GB Linux VM, with client, server, Postgres and Redis on the same machine. Your numbers will differ.

## Quick start

```bash
docker compose up --build          # Postgres + Redis + API on :3000 (migrates and seeds 120 demo products)
npm ci && npm run build
npm run demo                       # the terminal demo from the GIF
```

Without Docker: set `DATABASE_URL` and `REDIS_URL` (see `.env.example`), then `npm run build && npm run db:migrate && npm run db:seed && npm start`.

Connect any MCP client (Claude Desktop, Cursor, MCP Inspector) to `http://localhost:3000/mcp` (Streamable HTTP).

## Tools

| Tool                                                  | What it does                                                                                                                                                             | Read-only |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| `search_products`                                     | Free text + filters (category, metal, purity, gemstone, USD price range, stock), sort, cursor pagination. Returns `match_mode` so the agent knows if every word matched. | yes       |
| `get_product`                                         | Full product by `id` or `sku`: description, weight, stock, tags, price.                                                                                                  | yes       |
| `create_cart`                                         | New empty cart. Optional `idempotency_key`: a retry returns the same cart.                                                                                               | no        |
| `add_to_cart`                                         | Add a product by `product_id` or `sku`. Checks stock and limits in one atomic Redis script. Same `idempotency_key` again = applied once (`idempotent_replay: true`).     | no        |
| `update_cart_item`                                    | Set an exact quantity; `0` removes the line. Safe to retry by design.                                                                                                    | no        |
| `get_cart`                                            | Lines with live prices, line totals, subtotal in cents, `expires_at`, and per-line `issue` (`insufficient_stock`, `product_removed`).                                    | yes       |
| `checkout` (needs human approval), `get_order_status` | _coming next_                                                                                                                                                            |           |

Every tool has a JSON Schema for input and output, returns `structuredContent` plus a short text version, and returns `isError: true` with a clear message (not a crash) when the call is wrong, so the model can fix it.

---

## Architecture

```mermaid
flowchart LR
  A[AI agent / MCP client] -- "POST /mcp (Streamable HTTP, stateless)" --> B[McpController]
  B --> C[McpServer per request]
  C --> D[catalog tools<br/>search_products, get_product]
  C --> K[cart tools<br/>create_cart, add_to_cart,<br/>update_cart_item, get_cart]
  E[Demo store / REST client] -- "/api/products, /api/carts" --> F[REST controllers]
  D --> G[CatalogService]
  F --> G
  F --> L
  K --> L[CartService]
  G --> H[(PostgreSQL 16<br/>products, tsvector + GIN)]
  L -- "stock + live prices" --> H
  L -- "atomic Lua scripts, TTL" --> M[(Redis 7<br/>carts, idempotency keys)]
```

- **NestJS 12 + Fastify**, TypeScript (ESM), TypeORM 1.x, PostgreSQL 16, Redis 7 (ioredis), official MCP TypeScript SDK.
- **Stateless MCP:** a new `McpServer` per request, no session in memory, so any replica can answer any call.
- **One schema, two surfaces:** the same zod schemas validate MCP tool calls and the REST API.
- **Carts in Redis, catalog in Postgres:** carts are short-lived and written often, so they live in Redis with a TTL. Every cart write is one Lua script (check + write together), so parallel calls cannot break the limits. Prices are never stored in the cart: `get_cart` reads live prices and stock from Postgres.
- Design decisions and trade-offs: [docs/DECISIONS.md](docs/DECISIONS.md).

## Search eval

`npm run eval` sends 30 agent-style requests to the running server and checks each result against a rule computed from the deterministic seed (the "oracle"). It covers filters, sorting, stemming (`earring` finds earrings), brand and tag search, natural-language fallback, quotes/minus syntax, SQL-looking and unicode input, and 4 invalid calls that must return tool errors.

## Failure modes found

- **Generated column rejected:** Postgres refused the `tsvector` generated column because `array_to_string()` is not IMMUTABLE. Fixed with a tiny IMMUTABLE wrapper function.
- **Long natural-language queries returned 0 results** with strict "all words" matching. Added an "any word" fallback, flagged with `match_mode: "any_terms"`.
- **REST `?q=` was silently ignored** (the schema field is `query`, and unknown keys were stripped). Found by a manual check, fixed with an alias and covered by a test.
- **Eval first run: 28 / 30.** Both failures were wrong expectations in my eval (the catalog has no pearl earrings and no Cuban link chains). I changed those cases to check the correct behaviour: a flagged fallback, not a fake exact match.
- **Agent retries could double-add items.** A timeout after `add_to_cart` makes agents call again. Fixed with `idempotency_key`: the key and the request fingerprint are stored in the same Lua script as the write, so even 20 parallel retries add once. A key reused with different arguments is rejected, not silently ignored.
- **A failed add must not burn the key.** If an add fails (e.g. over the stock limit), the key is not saved, so the agent can retry with the same key after fixing the call. Covered by a test.
- **Stock can change after an item is in the cart.** Carts do not reserve stock (reservation belongs to checkout, next). `get_cart` re-checks every line and marks `insufficient_stock` or `product_removed`, and `has_issues` tells the agent to fix the cart first.
- **Known limits:** no typo tolerance yet; carts do not reserve stock; no auth yet, so anyone with a `cart_id` (a random UUID) can read or change that cart until OAuth arrives; offset pagination can skip or repeat items if the catalog changes between pages. OAuth 2.1 is on the roadmap, so do not expose this server publicly yet.

## Roadmap (MVP)

- [x] Synthetic jewelry catalog (120 products, deterministic seed)
- [x] `search_products`, `get_product` over Streamable HTTP
- [x] Tests, CI, search eval, latency benchmark, demo GIF
- [x] Carts in Redis: `create_cart`, `add_to_cart`, `update_cart_item`, `get_cart` (idempotent, TTL, stock checks)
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
