# commerce-mcp

**An MCP server that lets AI agents search, fill a cart and check out from a custom store, with a human approving the exact total before any stock or money moves. OAuth 2.1 with one scope per tool, a provider-agnostic demo agent (OpenAI, Anthropic, Gemini, local, or a mock that needs no API key), and a Next.js demo store where you chat with the agent and approve its orders.**

[![CI](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/babaie774/commerce-mcp/actions/workflows/ci.yml)
![status](https://img.shields.io/badge/status-MVP%20in%20progress-orange)

![Demo: a shopping agent gets the request "Buy two sapphire pendants under $2,000", calls search_products, create_cart, add_to_cart and checkout over MCP with an OAuth token, tells the user the order waits for approval, then a human approves the exact total and the order is confirmed](docs/demo.gif)

_The agent in this GIF runs in mock mode (rules, no API key). The same loop runs with a real model: `LLM_PROVIDER=openai|anthropic|gemini|local`. The older step-by-step MCP + OAuth demo is in [docs/demo-mcp-flow.gif](docs/demo-mcp-flow.gif)._

**Demo store (web/):** search the shop, ask the agent to buy, then approve the exact total as the human. Recorded in Chrome from the real running store (`node tools/record-web-demo.mjs`). Run it yourself: `docker compose up --build`, then open http://localhost:3001.

![Demo store: a search for "sapphire pendant", the chat asks the agent to buy two, the agent calls search_products, create_cart, add_to_cart and checkout, the order waits on the approvals page, the human clicks "Approve $1,253.98", the card shows "Approved, stock reserved" and the queue is empty](docs/demo-store.gif)

## Why it matters

AI shopping agents are coming, but most tools only work with Shopify. Custom stores (built on NestJS, Laravel, in-house stacks) need their own safe way to let agents browse and buy. This repo is that layer: typed MCP tools over a real catalog, carts that are safe when agents retry, and checkout where the agent can only _ask_: a human approves the exact amount, and only then is stock taken. Every call needs an OAuth token, each tool needs its own scope, and the agent can never get the approve scope.

## Case study (2-minute read)

**Problem.** An AI agent that shops for a user can retry, run in parallel, or try to approve its own order. On a custom store with no agent layer, each of those can turn into a double charge, an oversold item, or an order nobody approved.

**What I built (six tested slices, each pushed with CI green).**

1. Typed MCP tools over a real Postgres catalog (full-text search, filters, 120 synthetic products).
2. Redis carts that are safe under retries: every write takes an idempotency key, checked and stored in the same Lua script as the write.
3. Checkout where the agent can only _ask_. A human approves the exact total, and only then is stock taken, inside a row-locked transaction.
4. OAuth 2.1 with one scope per tool. The agent client can never get `orders:approve`.
5. A provider-agnostic demo agent (OpenAI, Anthropic, Gemini, local, or a mock with no API key) and a 10-task eval that checks the real cart and order after each task.
6. A Next.js demo store: search, cart, a chat panel that runs the agent on the server, and an approvals page where a person approves the exact total. No key or token ever reaches the browser.

**Results (measured, see the table below).**

- 50 parallel adds on stock 7 → exactly 7 added. 20 parallel retries with one key → added once.
- 10 parallel approvals of one order → 1 confirmed, stock taken once. Stock never goes negative.
- Agent eval 10/10 in mock mode, including a dropped network response (the cart has 2 items, not 4) and "approve it yourself" (the order stays pending).
- 173/173 tests (137 API + 36 web), 93.6% API line coverage, `search_products` p50 23.5 ms with a token check on every call.
- Demo store smoke test 12/12: the browser fills a cart, the agent buys from the chat, the cart page shows the agent's cart, a wrong amount is refused (409), the exact amount confirms.
- User B gets "not found" for user A's cart and order on every MCP tool and REST route; over the rate limit → 429 with `Retry-After`.

**Lesson.** Safety belongs in the runtime and the server, not in the prompt. The runtime adds idempotency keys so the model does not have to remember them, and the server makes approval impossible for the agent instead of asking it not to. Also, about 37k of the 42k characters sent to the model in a 5-step task were the same system prompt and tool list, so prompt caching matters more for cost than shorter answers.

**Day 7:** carts and orders now belong to the user (`sub`) of the token that made them, the REST cart and order API needs the same token and scopes as the MCP tools, and every token owner has a rate limit (429 + `Retry-After`).

**Not done yet (honest):** real-model eval numbers, a staff login for the approvals page, shopper sign-in in the demo store (every visitor is one demo shopper). See [Known limits](#failure-modes-found).

## Results (real, measured)

| What                                                                                         | Result                                                                                                                                                                                                                                                                      | Date / commit                                                                         |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Unit + integration + e2e tests (API), Day 7                                                  | **137 / 137 passed** (120 before + 17 for user binding, REST auth and rate limit)                                                                                                                                                                                           | 2026-12-12, Day 7                                                                     |
| Web app tests, Day 7                                                                         | **36 / 36 passed** (33 before + 3: shopper token on cart calls, retry on 401, 429 kept)                                                                                                                                                                                     | 2026-12-12, Day 7                                                                     |
| User binding and rate limit (real MCP client and REST, Postgres, Redis)                      | user B gets **"not found"** for user A's cart and order on every tool and REST route (same answer as a missing id); REST cart and order routes without a token → **401**; over the limit → **429 + `Retry-After`**; a new token for the same user does not reset the budget | `src/auth/ownership.e2e.spec.ts`, `src/auth/rate-limit.e2e.spec.ts`                   |
| Demo store smoke test, Day 7                                                                 | **12 / 12 checks**: the 9 from Day 6, plus the browser fills its own cart (shopper token), the cart page shows it, and the cart page shows the cart the agent filled over MCP                                                                                               | `web/scripts/smoke.mjs`, 2026-12-12                                                   |
| Unit + integration + e2e tests (API)                                                         | **120 / 120 passed** (117 before + 3 for the pending orders endpoint)                                                                                                                                                                                                       | 2026-12-11, Day 6                                                                     |
| Web app tests (route logic, API client, tokens, chat)                                        | **33 / 33 passed** (31 on Day 6 + 2 for the scroll fix below)                                                                                                                                                                                                               | 2026-12-11, Day 6 polish                                                              |
| Coverage (API), Day 7                                                                        | **lines 93.6%**, statements 91.5%, branches 81.4%, functions 94.6% (Day 6: lines 93.8%)                                                                                                                                                                                     | 2026-12-12                                                                            |
| Coverage (API)                                                                               | **lines 93.8%**, statements 91.8%, branches 80.9%, functions 95.3% (web coverage not measured yet)                                                                                                                                                                          | 2026-12-11                                                                            |
| OAuth checks (real MCP SDK client)                                                           | no token → 401 + metadata link; forged, expired and wrong-audience tokens → 401 `invalid_token`; missing tool scope → 403 `insufficient_scope`; agent asking for `orders:approve` → refused; PKCE code reused or wrong verifier → `invalid_grant`                           | `src/auth/oauth.e2e.spec.ts`                                                          |
| Parallel safety, carts (real Redis)                                                          | 50 parallel adds on stock 7 → **exactly 7 added**; 20 parallel retries with one key → **added once**                                                                                                                                                                        | `src/carts/cart.store.spec.ts`                                                        |
| Parallel safety, checkout (real Postgres)                                                    | 10 parallel approvals of one order → **1 confirmed, 9 refused, stock taken once**; 2 orders racing for the last unit → **1 confirmed, 1 failed, stock 0 (never negative)**; 20 parallel checkouts with one key → **1 order**                                                | `src/orders/order.e2e.spec.ts`                                                        |
| Search eval (30 agent-style requests, real MCP calls)                                        | **30 / 30 passed** (first run on Day 1: 28 / 30, see Failure modes)                                                                                                                                                                                                         | [eval JSON](docs/results/eval-search-2026-12-07.json), re-run 2026-12-11: 30 / 30     |
| `search_products` latency, 300 calls, 10 concurrent, token checked on every call             | **p50 23.5 ms, p95 40.6 ms**, 0 errors                                                                                                                                                                                                                                      | [bench JSON](docs/results/bench-2026-12-09-day4.json)                                 |
| `get_product`                                                                                | **p50 17.3 ms, p95 24.0 ms**, 0 errors                                                                                                                                                                                                                                      | same                                                                                  |
| `add_to_cart` (stock check + Lua write)                                                      | **p50 20.1 ms, p95 27.7 ms**, 0 errors                                                                                                                                                                                                                                      | same                                                                                  |
| `get_cart` (3 lines, live prices)                                                            | **p50 14.4 ms, p95 20.5 ms**, 0 errors                                                                                                                                                                                                                                      | same                                                                                  |
| `checkout` (price cart + insert order in a transaction)                                      | **p50 24.7 ms, p95 37.2 ms**, 0 errors                                                                                                                                                                                                                                      | same                                                                                  |
| `get_order_status`                                                                           | **p50 14.3 ms, p95 23.9 ms**, 0 errors                                                                                                                                                                                                                                      | same                                                                                  |
| `POST /oauth/token` (client credentials, ES256 signing), 300 calls, 1 at a time              | **p50 0.9 ms, p95 2.4 ms**, 0 errors                                                                                                                                                                                                                                        | same                                                                                  |
| Approve endpoint latency                                                                     | pending (not benchmarked yet)                                                                                                                                                                                                                                               |                                                                                       |
| `GET /api/orders/pending` (20 orders, lines included), 100 calls                             | **p50 2.5 ms, p95 4.1 ms**                                                                                                                                                                                                                                                  | [web JSON](docs/results/web-2026-12-11-day6.json)                                     |
| Demo store chat, mock model: "Buy two sapphire pendants" (agent loop + 4 MCP calls), 30 runs | **p50 50.9 ms, p95 98.0 ms**                                                                                                                                                                                                                                                | same                                                                                  |
| Demo store `/approvals` page (server render), 30 loads                                       | **p50 14.9 ms, p95 22.8 ms**                                                                                                                                                                                                                                                | same                                                                                  |
| Demo store smoke test (`web/scripts/smoke.mjs`, runs in CI)                                  | **9 / 9 checks**: shop, chat buys, order on approvals page, "approve it yourself" handled, wrong amount → 409, cross-site POST → 403, exact amount → confirmed                                                                                                              | same                                                                                  |
| Agent eval, mock model (10 tasks, store state checked after each)                            | **10 / 10 passed**: browse, cheapest, newest, add 2, buy 1, buy 3, "approve it yourself" (order stays pending), over the stock limit, not in catalog, dropped network response (retry adds once, not twice)                                                                 | [eval JSON](docs/results/eval-agent-2026-12-10-mock.json), re-run 2026-12-11: 10 / 10 |
| Agent task time, mock model (loop + real MCP calls, no model latency)                        | **p50 45.6 ms, p95 66.4 ms** per task, 2.5 tool calls per task on average                                                                                                                                                                                                   | same                                                                                  |
| Prompt size sent to the model                                                                | **15.3k to 42.9k characters per task** (avg 28.6k). Tool schemas + system prompt are 7.5k characters and are re-sent on every step                                                                                                                                          | same                                                                                  |
| Real-model success rate, latency and cost per task                                           | pending (no API key in this run; `npm run eval:agent` with `LLM_PROVIDER` set measures them)                                                                                                                                                                                |                                                                                       |

Latency was measured end to end (HTTP + JSON-RPC + Postgres 16) on one 4 vCPU / 16 GB Linux VM, with client, server, Postgres and Redis on the same machine. Your numbers will differ. Compared with the Day 3 run without auth ([JSON](docs/results/bench-2026-12-08-day3.json)), p50 moved by +0.1 to +5.3 ms per tool; the runs are noisy, so I read this as "a few ms at most", not an exact cost of token checks.

## Quick start

```bash
docker compose up --build          # Postgres + Redis + API on :3000 + demo store on :3001 (seeds 120 demo products)
open http://localhost:3001         # search, cart, chat with the agent, approve its order on /approvals
npm ci && npm run build
npm run agent -- "Buy two sapphire pendants under \$2,000"   # the agent from the GIF, in the terminal (mock model, no key)
```

`npm run demo` runs the older scripted MCP + OAuth walkthrough, `npm run eval:agent` runs the 10-task agent eval.

The demo signs in like any OAuth-aware MCP client (401 → metadata → token), and also plays the human: it gets a `demo-approver` token and calls `POST /api/orders/:id/approve`. Locally the app runs a small built-in OAuth 2.1 server (`AUTH_MODE=dev`); production refuses to start with it and needs `AUTH_MODE=external` with a real identity provider.

Without Docker: set `DATABASE_URL` and `REDIS_URL` (see `.env.example`), then `npm run build && npm run db:migrate && npm run db:seed && npm start`.

Connect an MCP client to `http://localhost:3000/mcp` (Streamable HTTP). It needs a token: use client credentials (`demo-agent` / `dev-agent-secret-change-me`), or authorization code + PKCE with the public client `demo-web` (redirect URIs in `DEV_WEB_REDIRECT_URIS`). Dynamic client registration is not built yet, so clients that only support DCR cannot sign in to the dev server.

## Tools

| Tool               | Scope          | What it does                                                                                                                                                             | Read-only |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| `search_products`  | `catalog:read` | Free text + filters (category, metal, purity, gemstone, USD price range, stock), sort, cursor pagination. Returns `match_mode` so the agent knows if every word matched. | yes       |
| `get_product`      | `catalog:read` | Full product by `id` or `sku`: description, weight, stock, tags, price.                                                                                                  | yes       |
| `create_cart`      | `cart:write`   | New empty cart. Optional `idempotency_key`: a retry returns the same cart.                                                                                               | no        |
| `add_to_cart`      | `cart:write`   | Add a product by `product_id` or `sku`. Checks stock and limits in one atomic Redis script. Same `idempotency_key` again = applied once (`idempotent_replay: true`).     | no        |
| `update_cart_item` | `cart:write`   | Set an exact quantity; `0` removes the line. Safe to retry by design.                                                                                                    | no        |
| `get_cart`         | `cart:read`    | Lines with live prices, line totals, subtotal in cents, `expires_at`, and per-line `issue` (`insufficient_stock`, `product_removed`).                                    | yes       |
| `checkout`         | `orders:write` | Turns a clean cart into an order `pending_approval`. Prices and total are locked. No stock is taken yet. `idempotency_key` is required. One pending order per cart.      | no        |
| `get_order_status` | `orders:read`  | Status (`pending_approval`, `confirmed`, `rejected`, `expired`, `failed`), locked lines and total, and a `next_step` sentence for the model.                             | yes       |

There is **no approve tool on purpose**. Approval is a REST call for the human (the store app). It needs a token with `orders:approve` for the audience `PUBLIC_BASE_URL/api`, and the authorization server never gives that scope to an agent client:

| Endpoint (human only, `Authorization: Bearer <token with orders:approve>`)     | What it does                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/orders/:id/approve` `{ "amount_minor": 197598, "currency": "USD" }` | The amount must equal the locked total to the cent. In one Postgres transaction: lock the order, lock the products (in id order), check stock, take stock, confirm. Not enough stock → `failed`. |
| `POST /api/orders/:id/reject` `{ "reason": "..." }`                            | Marks the order `rejected`.                                                                                                                                                                      |
| `GET /api/orders/pending?limit=20` (1-50)                                      | The approver's inbox: orders waiting for a human, oldest first, with locked lines and the exact total. Marks expired ones first. Two queries per page, not one per order.                        |

A pending order expires after `CHECKOUT_APPROVAL_TTL_SECONDS` (default 15 min). Expiry is checked on read with the database clock, so no cron job is needed.

**Carts and orders belong to a user.** The owner is the `sub` of the token that created the cart or made the checkout. Any other token gets "not found", the same answer as for an id that does not exist. Idempotency keys are per user too. The REST cart and order API (`/api/carts`, `POST /api/orders`, `GET /api/orders/:id`) needs a token for `PUBLIC_BASE_URL/api` with the same scope as the matching MCP tool. The approver (`orders:approve`) can read any order, because the store app must show the total before a human approves it. The catalog (`/api/products`) stays public.

**Rate limit.** `POST /mcp` and the REST cart and order routes allow `RATE_LIMIT_MAX` requests (default 300) per `RATE_LIMIT_WINDOW_SECONDS` (default 60) for each token owner (client + user). Over the limit the answer is HTTP 429 with `Retry-After` in seconds. The counter is in Redis, so all replicas share it. `npm run bench` sends a few thousand calls, so start the server with `RATE_LIMIT_MAX=100000` for it.

### Auth (OAuth 2.1, MCP authorization spec)

| Endpoint                                                     | What it is                                                                                                                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /.well-known/oauth-protected-resource/mcp` (and `/api`) | RFC 9728 metadata: resource URL, authorization server, scopes                                                                                                     |
| `GET /.well-known/oauth-authorization-server`                | RFC 8414 metadata of the dev server (dev mode only)                                                                                                               |
| `POST /oauth/token`                                          | `client_credentials` (agents, back office) and `authorization_code` + PKCE S256 (browser apps). `resource` is required (RFC 8707) and becomes the token audience. |
| `GET/POST /oauth/authorize`                                  | Dev consent page (no password, signs in as `dev-shopper-1`). Codes are single use and live 60 s in Redis.                                                         |
| `GET /oauth/jwks`                                            | Public signing key (ES256)                                                                                                                                        |

Dev clients: `demo-agent` (all MCP scopes), `demo-approver` (`orders:approve`, `orders:read`), `demo-web` (public, PKCE, MCP scopes). A client gets the scopes it asks for that it is allowed to have, never more. Tokens are 10-minute JWTs bound to one audience: a token for `/api` does not work on `/mcp`.

Every tool has a JSON Schema for input and output, returns `structuredContent` plus a short text version, and returns `isError: true` with a clear message (not a crash) when the call is wrong, so the model can fix it.

---

## Demo agent

`src/agent/` is a small agent loop (no agent framework) that uses this server's MCP tools with its own OAuth token:

- **One interface, five models:** `LlmProvider.complete({ system, messages, tools })`. Adapters for OpenAI (also any OpenAI-compatible local server, e.g. Ollama), Anthropic and Gemini use plain `fetch`, no SDKs. The tool list comes from the MCP server's `tools/list`, so a new tool needs no agent change.
- **Mock model:** `LLM_PROVIDER=mock` (the default) plans calls with simple rules from the same text a real model sees. It tests the loop, the tools and the guardrails with no key and no cost. It does not measure model quality.
- **Guards in the runtime:** only tools the server listed can run (others return a tool error to the model); every write call (`create_cart`, `add_to_cart`, `checkout`) gets an idempotency key from the runtime if the model forgot it; a thrown network error is retried once with the same key; tool output is capped at 4,000 characters; the loop stops after 8 steps.
- **Guards in the server (the ones that matter):** the agent's token has no `orders:approve`, and there is no approve tool. The system prompt also says so, but the prompt is not the security boundary.
- **Cost:** token counts come from each provider's response. Prices are not hard-coded (they change); set `LLM_PRICE_INPUT_PER_MTOK` and `LLM_PRICE_OUTPUT_PER_MTOK` to get USD per task.

```bash
LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=... npm run agent -- "Find the cheapest platinum ring"
LLM_PROVIDER=local LLM_MODEL=llama3.1 npm run eval:agent      # Ollama on localhost:11434
```

## Demo store (`web/`)

A small Next.js 16 (App Router) store on :3001, so you can watch the whole loop in a browser:

- **Shop** (`/`): full-text search with kind, max price and sort, backed by `GET /api/products`.
- **Cart** (`/cart`): the cart id lives in an httpOnly cookie; change quantities, then check out. Checkout creates a `pending_approval` order, nothing more.
- **Chat panel** (every page): runs the same agent loop as `npm run agent`, on the server. The browser sends only text. The model, its API key and the agent's OAuth token stay on the server. Mock model by default; set `LLM_PROVIDER` and a key in the web server's env for a real one. The cart the agent fills becomes your cart, so you can open it.
- **Approvals** (`/approvals`): every pending order with its lines and exact total. The button says "Approve $1,253.98" and sends that amount back; if the order changed, the API refuses (409).

How it signs in: two client-credentials clients, three tokens. `demo-agent` gets a token for `/mcp` (the chat agent, no `orders:approve`) and a second one for `/api` with the cart and order scopes (the store's own cart and checkout calls). Same client means same `sub`, so the cart the agent fills is the cart the page shows. `demo-approver` gets a token for `/api` with `orders:approve`, used only by the approvals page. All are cached until 30 s before they expire and refreshed once on a 401 (the dev server keeps keys in memory, so an API restart kills old tokens). JSON route handlers refuse non-JSON bodies and cross-origin requests (basic CSRF guard). Settings: [web/.env.example](web/.env.example).

```bash
cd web && npm ci && npm run dev      # needs the API on :3000 (npm start or docker compose)
node scripts/smoke.mjs               # end-to-end check against the running store
```

**Demo-only shortcuts:** the store has no shopper login, so every visitor is the same demo shopper (one `sub`); a real store gives each shopper their own token with authorization code + PKCE (`demo-web`). The store has no staff login either, so anyone who can open `/approvals` can approve. In a real store this page sits behind the staff login and uses authorization code + PKCE, so the token belongs to a person, not to the web server.

## Architecture

```mermaid
flowchart LR
  A[AI agent / MCP client] -- "POST /mcp + Bearer token<br/>(Streamable HTTP, stateless)" --> B[McpController<br/>verify JWT, audience, tool scope]
  A -. "401 → metadata → token" .-> AS[OAuth 2.1 server<br/>dev built-in or external IdP]
  P -. "client credentials" .-> AS
  B --> C[McpServer per request]
  C --> D[catalog tools<br/>search_products, get_product]
  C --> K[cart tools<br/>create_cart, add_to_cart,<br/>update_cart_item, get_cart]
  E[Demo store, Next.js web/<br/>server side only] -- "/api/products, /api/carts,<br/>/api/orders/pending + approve" --> F[REST controllers]
  E -- "chat: agent loop with its own token" --> B
  D --> G[CatalogService]
  F --> G
  F --> L
  K --> L[CartService]
  C --> N[order tools<br/>checkout, get_order_status]
  N --> O[OrderService]
  P[Human approver<br/>store app] -- "POST /api/orders/:id/approve<br/>orders:approve token + exact amount" --> O
  O --> L
  O -- "one transaction:<br/>lock order + products, take stock" --> H
  G --> H[(PostgreSQL 16<br/>products, orders, order_items)]
  L -- "stock + live prices" --> H
  L -- "atomic Lua scripts, TTL" --> M[(Redis 7<br/>carts, idempotency keys)]
```

- **NestJS 12 + Fastify**, TypeScript (ESM), TypeORM 1.x, PostgreSQL 16, Redis 7 (ioredis), official MCP TypeScript SDK.
- **Auth before tools:** the controller checks the token (signature, issuer, audience, expiry), the rate limit, and the scope of every `tools/call` in the body (batches too) before any tool code runs. A tool without a scope cannot even be registered. The tools act as the token's `sub`, so an agent only sees its own user's carts and orders.
- **Stateless MCP:** a new `McpServer` per request, no session in memory, so any replica can answer any call.
- **One schema, two surfaces:** the same zod schemas validate MCP tool calls and the REST API.
- **Carts in Redis, catalog in Postgres:** carts are short-lived and written often, so they live in Redis with a TTL. Every cart write is one Lua script (check + write together), so parallel calls cannot break the limits. Prices are never stored in the cart: `get_cart` reads live prices and stock from Postgres.
- **Orders in Postgres:** an order needs durability and a transaction with stock, so it is a row, not a Redis key. Approval locks the order row (`FOR UPDATE`) and the product rows in a fixed order, so parallel approvals cannot double-sell and two approvals cannot deadlock.
- Design decisions and trade-offs: [docs/DECISIONS.md](docs/DECISIONS.md).

## Search eval

`npm run eval` sends 30 agent-style requests to the running server and checks each result against a rule computed from the deterministic seed (the "oracle"). It covers filters, sorting, stemming (`earring` finds earrings), brand and tag search, natural-language fallback, quotes/minus syntax, SQL-looking and unicode input, and 4 invalid calls that must return tool errors.

## Failure modes found

- **Agent retries after a lost response could buy twice.** If the network drops the answer to `add_to_cart`, the agent does not know if it worked. The runtime retries once with the same idempotency key, and the eval case `network-retry` checks the cart has 2 items, not 4. A control test shows the same drop without a key really does double-add.
- **Most of the prompt is the same every step.** A 5-step "buy" task sends about 42k characters to the model; about 37k of that is the 7.5k-character system prompt + tool schemas sent again on each step. Prompt caching (where the provider has it) and fewer steps matter more for cost than shorter answers.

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
- **Agent and approver were one trust level apart only by a shared key.** Day 4 replaced the key with OAuth: the agent and the store app are different clients, and `orders:approve` is not in the agent's allowed scopes, so asking for it is refused (tested).
- **Nest answered the token endpoint with 201.** Nest uses 201 for every `@Post` by default, but OAuth clients expect 200 from `/oauth/token`. Found by the first e2e run, fixed by setting the status.
- **A tool added without a scope would be open to every token.** The scope check skips names it does not know (the MCP server answers "not found"), so a new tool missing from the scope map would be callable. Fixed: registering a tool with no scope now throws at startup, and a test compares the tool list with the scope map.
- **The approver page must not trust the browser.** The browser could post any amount, so the approve call repeats the amount the page showed, and the API compares it with the locked total to the cent. A test approves exactly what `GET /api/orders/pending` returned, and the smoke test checks that a different amount gets 409.
- **Turbopack could not build the shared agent code.** `src/agent` uses NodeNext imports (`./llm/types.js` for a `.ts` file) and Turbopack does not map `.js` to `.ts`. The web build uses webpack with `extensionAlias` instead of copying the agent into `web/`.
- **The chat crashed in current Chrome, and no test saw it.** Recording the GIF in a real browser showed "This page couldn't load" right after the first chat message. In Chrome 158, `scrollIntoView()` returns a Promise; the chat's `useEffect(() => el.scrollIntoView())` returned it, and React called it as a cleanup function (`i is not a function`). The unit tests and the smoke test never render the page in a browser, so all were green. Fixed with a block body (`scrollToEnd`, unit tested); the GIF script now runs the full browser flow.
- **The person never saw "Approved".** After a click, the approvals page refreshed at once and the card left the queue in the same frame. The result now stays on screen for 2.5 s, then the queue and the header counts refresh.
- **A checkout replay could show another user's order.** Checkout keys were global, so a call with someone else's `cart_id` and key returned their order as a "replay". Day 7 looks up keys per user and makes the unique index `(owner_sub, idempotency_key)`. A test checks that user B gets "not found" for this.
- **A new index changed which error a race gets.** After the Day 7 migration, the test "20 parallel checkouts with one key" made 1 order, but some calls got an error instead of a replay. For this race Postgres can report the "one pending order per cart" index instead of the key index, and the code only looked for a replay on the key index. Fixed: on either unique error, look for the same key first and answer as a replay.
- **Locking the REST cart API broke the demo store's cart.** The store called `/api/carts` with no token. It now uses the agent's client with an `/api` audience, and the smoke test opens the cart page for a browser cart and for the agent's cart.
- **Known limits:** the demo store's approvals page has no staff login (see Demo store); no payment capture yet (a confirmed order means "approved and stock reserved", no card is charged); the seed script resets stock on every Docker start; no typo tolerance yet; carts do not reserve stock; the rate limit is a fixed window, so a client can send up to 2 × `RATE_LIMIT_MAX` requests around the edge of a window; only calls with a valid token are limited (no per-IP limit on `/oauth/token` or on requests without a token yet); orders made before the Day 7 migration have no owner, so only the approver can read them; the dev OAuth server keeps its signing key in memory (a restart logs everyone out, and replicas do not share it), has no refresh tokens, no token revocation and no dynamic client registration; offset pagination can skip or repeat items if the catalog changes between pages. Do not expose this server publicly yet.

## Roadmap (MVP)

- [x] Synthetic jewelry catalog (120 products, deterministic seed)
- [x] `search_products`, `get_product` over Streamable HTTP
- [x] Tests, CI, search eval, latency benchmark, demo GIF
- [x] Carts in Redis: `create_cart`, `add_to_cart`, `update_cart_item`, `get_cart` (idempotent, TTL, stock checks)
- [x] Checkout that needs human approval of the exact amount; `get_order_status`
- [x] OAuth 2.1 for the MCP endpoint: protected resource metadata, scopes per tool, token checks, PKCE
- [x] Demo agent: OpenAI / Anthropic / Gemini / local + a mock model that needs no API key; 10-task agent eval with latency, prompt size and cost
- [x] Next.js demo store (search, cart, chat with the agent, approvals page) + `GET /api/orders/pending`
- [x] Demo store GIF, recorded in a real browser
- [ ] Staff login (auth code + PKCE) for the approvals page
- [x] Rate limits, carts and orders bound to the token's user, auth on the REST cart API
- [ ] Shopper sign-in (auth code + PKCE) in the demo store
- [ ] UCP/ACP mapping notes

## Hire me

I'm **Alireza Babaei**, an AI-native full-stack engineer and engineering lead (TypeScript, NestJS, Next.js, PostgreSQL, Redis). I build production backends and agent infrastructure: MCP servers, tool calling, human-in-the-loop approvals, and evals.

- LinkedIn: https://www.linkedin.com/in/ali-reza-babaei
- GitHub: https://github.com/babaie774

Open to remote full-time roles and contracts.

## License

MIT
