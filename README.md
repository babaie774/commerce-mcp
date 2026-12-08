# commerce-mcp

**An MCP server that lets AI agents search, fill a cart and check out from a custom store, with a human approving the exact total before any stock or money moves.**

[![CI](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml)
![status](https://img.shields.io/badge/status-MVP%20in%20progress-orange)

![Demo: an agent finds a diamond ring, adds two to a cart with a safe retry, checks out, a human approval with the wrong amount is refused, the exact amount confirms the order](docs/demo.gif)

## Why it matters

AI shopping agents are coming, but most tools only work with Shopify. Custom stores (built on NestJS, Laravel, in-house stacks) need their own safe way to let agents browse and buy. This repo is that layer: typed MCP tools over a real catalog, carts that are safe when agents retry, and checkout where the agent can only _ask_: a human approves the exact amount, and only then is stock taken.

## Results (real, measured)

| What                                                    | Result                                                                                                                                                                                                                       | Date / commit                                                            |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Unit + integration + e2e tests                          | **73 / 73 passed** (60 before + 13 checkout/approval tests)                                                                                                                                                                  | 2026-12-08, Day 3                                                        |
| Coverage                                                | **lines 90.8%**, statements 89.3%, branches 83.3%, functions 92.4%                                                                                                                                                           | 2026-12-08                                                               |
| Parallel safety, carts (real Redis)                     | 50 parallel adds on stock 7 → **exactly 7 added**; 20 parallel retries with one key → **added once**                                                                                                                         | `src/carts/cart.store.spec.ts`                                           |
| Parallel safety, checkout (real Postgres)               | 10 parallel approvals of one order → **1 confirmed, 9 refused, stock taken once**; 2 orders racing for the last unit → **1 confirmed, 1 failed, stock 0 (never negative)**; 20 parallel checkouts with one key → **1 order** | `src/orders/order.e2e.spec.ts`                                           |
| Search eval (30 agent-style requests, real MCP calls)   | **30 / 30 passed** (first run on Day 1: 28 / 30, see Failure modes)                                                                                                                                                          | [eval JSON](docs/results/eval-search-2026-12-07.json), re-run 2026-12-08 |
| `search_products` latency, 300 calls, 10 concurrent     | **p50 21.4 ms, p95 36.6 ms**, 0 errors                                                                                                                                                                                       | [bench JSON](docs/results/bench-2026-12-08-day3.json)                    |
| `get_product`                                           | **p50 14.7 ms, p95 23.3 ms**, 0 errors                                                                                                                                                                                       | same                                                                     |
| `add_to_cart` (stock check + Lua write)                 | **p50 16.9 ms, p95 25.0 ms**, 0 errors                                                                                                                                                                                       | same                                                                     |
| `get_cart` (3 lines, live prices)                       | **p50 13.9 ms, p95 20.1 ms**, 0 errors                                                                                                                                                                                       | same                                                                     |
| `checkout` (price cart + insert order in a transaction) | **p50 19.4 ms, p95 30.7 ms**, 0 errors                                                                                                                                                                                       | same                                                                     |
| `get_order_status`                                      | **p50 13.2 ms, p95 23.1 ms**, 0 errors                                                                                                                                                                                       | same                                                                     |
| Approve endpoint latency                                | pending (not benchmarked yet)                                                                                                                                                                                                |                                                                          |
| LLM cost per task                                       | pending (agent demo not built yet)                                                                                                                                                                                           |                                                                          |

Latency was measured end to end (HTTP + JSON-RPC + Postgres 16) on one 4 vCPU / 16 GB Linux VM, with client, server, Postgres and Redis on the same machine. Your numbers will differ.

## Quick start

```bash
docker compose up --build          # Postgres + Redis + API on :3000 (migrates and seeds 120 demo products)
npm ci && npm run build
npm run demo                       # the terminal demo from the GIF
```

The demo also plays the human: it calls `POST /api/orders/:id/approve` with the approver key (`APPROVER_API_KEY`, a dev default is used locally; production refuses to start without a real one).

Without Docker: set `DATABASE_URL` and `REDIS_URL` (see `.env.example`), then `npm run build && npm run db:migrate && npm run db:seed && npm start`.

Connect any MCP client (Claude Desktop, Cursor, MCP Inspector) to `http://localhost:3000/mcp` (Streamable HTTP).

## Tools

| Tool               | What it does                                                                                                                                                             | Read-only |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| `search_products`  | Free text + filters (category, metal, purity, gemstone, USD price range, stock), sort, cursor pagination. Returns `match_mode` so the agent knows if every word matched. | yes       |
| `get_product`      | Full product by `id` or `sku`: description, weight, stock, tags, price.                                                                                                  | yes       |
| `create_cart`      | New empty cart. Optional `idempotency_key`: a retry returns the same cart.                                                                                               | no        |
| `add_to_cart`      | Add a product by `product_id` or `sku`. Checks stock and limits in one atomic Redis script. Same `idempotency_key` again = applied once (`idempotent_replay: true`).     | no        |
| `update_cart_item` | Set an exact quantity; `0` removes the line. Safe to retry by design.                                                                                                    | no        |
| `get_cart`         | Lines with live prices, line totals, subtotal in cents, `expires_at`, and per-line `issue` (`insufficient_stock`, `product_removed`).                                    | yes       |
| `checkout`         | Turns a clean cart into an order `pending_approval`. Prices and total are locked. No stock is taken yet. `idempotency_key` is required. One pending order per cart.      | no        |
| `get_order_status` | Status (`pending_approval`, `confirmed`, `rejected`, `expired`, `failed`), locked lines and total, and a `next_step` sentence for the model.                             | yes       |

There is **no approve tool on purpose**. Approval is a REST call for the human (the store app), protected by a key the agent never has:

| Endpoint (human only, `Authorization: Bearer <APPROVER_API_KEY>`)              | What it does                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/orders/:id/approve` `{ "amount_minor": 197598, "currency": "USD" }` | The amount must equal the locked total to the cent. In one Postgres transaction: lock the order, lock the products (in id order), check stock, take stock, confirm. Not enough stock → `failed`. |
| `POST /api/orders/:id/reject` `{ "reason": "..." }`                            | Marks the order `rejected`.                                                                                                                                                                      |

A pending order expires after `CHECKOUT_APPROVAL_TTL_SECONDS` (default 15 min). Expiry is checked on read with the database clock, so no cron job is needed.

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
  C --> N[order tools<br/>checkout, get_order_status]
  N --> O[OrderService]
  P[Human approver<br/>store app] -- "POST /api/orders/:id/approve<br/>approver key + exact amount" --> O
  O --> L
  O -- "one transaction:<br/>lock order + products, take stock" --> H
  G --> H[(PostgreSQL 16<br/>products, orders, order_items)]
  L -- "stock + live prices" --> H
  L -- "atomic Lua scripts, TTL" --> M[(Redis 7<br/>carts, idempotency keys)]
```

- **NestJS 12 + Fastify**, TypeScript (ESM), TypeORM 1.x, PostgreSQL 16, Redis 7 (ioredis), official MCP TypeScript SDK.
- **Stateless MCP:** a new `McpServer` per request, no session in memory, so any replica can answer any call.
- **One schema, two surfaces:** the same zod schemas validate MCP tool calls and the REST API.
- **Carts in Redis, catalog in Postgres:** carts are short-lived and written often, so they live in Redis with a TTL. Every cart write is one Lua script (check + write together), so parallel calls cannot break the limits. Prices are never stored in the cart: `get_cart` reads live prices and stock from Postgres.
- **Orders in Postgres:** an order needs durability and a transaction with stock, so it is a row, not a Redis key. Approval locks the order row (`FOR UPDATE`) and the product rows in a fixed order, so parallel approvals cannot double-sell and two approvals cannot deadlock.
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
- **The agent could approve its own order** if approval were just another MCP tool, or if the approval link carried a secret the agent can read. So there is no approve tool, and the approve endpoint needs a separate key. The approval also has to repeat the exact total, so a human cannot approve a different amount from the one they saw.
- **Two orders, one last ring.** Each checkout only locks its price; stock is taken at approval. A test sets stock to 1 and approves two orders in parallel: one is `confirmed`, the other `failed` with `out_of_stock: <sku> (need 1, have 0)`. Stock never goes negative.
- **A pending order could block a cart forever** if nobody answers. Orders expire after 15 minutes (checked on read and on approve), and an expired order frees the cart for a new checkout.
- **Prices change after checkout.** The order keeps the price from checkout time, and that is the amount the human approves. A test raises the price after checkout and the order total does not move.
- **Known limits:** no payment capture yet (a confirmed order means "approved and stock reserved", no card is charged); the seed script resets stock on every Docker start; no typo tolerance yet; carts do not reserve stock; no auth on the agent side yet, so anyone with a `cart_id` or `order_id` (random UUIDs) can read that cart or order, and the approver key is one shared secret, until OAuth arrives; offset pagination can skip or repeat items if the catalog changes between pages. OAuth 2.1 is on the roadmap, so do not expose this server publicly yet.

## Roadmap (MVP)

- [x] Synthetic jewelry catalog (120 products, deterministic seed)
- [x] `search_products`, `get_product` over Streamable HTTP
- [x] Tests, CI, search eval, latency benchmark, demo GIF
- [x] Carts in Redis: `create_cart`, `add_to_cart`, `update_cart_item`, `get_cart` (idempotent, TTL, stock checks)
- [x] Checkout that needs human approval of the exact amount; `get_order_status`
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
