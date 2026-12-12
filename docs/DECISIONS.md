# Design decisions

Short records of the important choices: what, why, and what we gave up.

## 1. Stateless Streamable HTTP, one McpServer per request

- **What:** `POST /mcp` builds a new `McpServer` + transport for each request. No `Mcp-Session-Id`. `GET`/`DELETE /mcp` return 405.
- **Why:** no in-memory session state, so any replica can serve any request. Scaling is a plain load balancer, no sticky sessions (sticky long-lived connections caused real pain for me on a WebSocket chat service before).
- **Trade-off:** no server-to-client streaming or notifications. The tools in the MVP are request/response, so we do not need them yet. Building a server per request costs about 1 ms; measured end-to-end latency is in the README.

## 2. Postgres full-text search, not a search engine

- **What:** a generated `tsvector` column (name weight A; brand, category, metal, gemstone, tags weight B; description C) with a GIN index.
- **Why:** a store catalog of thousands of items does not need Elasticsearch. One database means one backup, one transaction, and no sync lag between stock and search.
- **Trade-off:** no typo tolerance and no vector/semantic search yet. Can add `pg_trgm` or `pgvector` later in the same database.
- **Gotcha found:** `array_to_string()` is only STABLE, and generated columns need IMMUTABLE functions. Fixed with a small IMMUTABLE SQL wrapper (`tags_to_text`).

## 3. "All words" first, then "any word" fallback

- **What:** search uses `websearch_to_tsquery` (all words must match). If that returns 0 rows, it retries with an OR query of the words and sets `match_mode: "any_terms"`.
- **Why:** agents often send long natural-language queries ("anniversary present for my wife, maybe a sapphire"). Strict AND returns nothing for those.
- **Trade-off:** the fallback can return weak matches. That is why the result says `match_mode`, so the agent can tell the user "no exact match, here are close ones" instead of pretending.
- **Safety:** the OR query is built only from `[a-z0-9]` words, so user text can never break `to_tsquery` syntax.

## 4. Money as integer cents

- **What:** `price_minor integer` + `currency`. Tool input takes USD major units (agents talk in dollars) and converts with `Math.round(x * 100)`.
- **Why:** no float errors (`0.1 + 0.2`). The output gives `amount_minor`, `currency`, and a formatted `display` string, so the model does not do math on floats.

## 5. Tool errors are results, not protocol errors

- **What:** "not found", bad cursor, or `min_price > max_price` return `isError: true` with a clear message.
- **Why:** the model can read the message and fix its next call. A JSON-RPC error often ends the agent's turn.

## 6. Opaque cursor bound to the filters

- **What:** `next_cursor` = base64url(offset + hash of filters). Using it with different filters is rejected.
- **Trade-off:** offset pagination can skip/repeat items if the catalog changes between pages. Fine for an MVP catalog; keyset pagination is the upgrade path.

## 7. Same zod schemas for MCP and REST

- **What:** `catalog.schemas.ts` is the single source of input/output shapes. The MCP SDK turns them into JSON Schema for `tools/list`; the REST controller uses the same parse.
- **Why:** the two surfaces cannot drift apart.

## 8. Deterministic synthetic catalog as a test oracle

- **What:** a seeded PRNG generates the same 120 products every time.
- **Why:** tests and the eval compute the expected answer in plain JS and compare with what SQL returns. No hand-written fixtures to keep in sync.

## 9. Carts in Redis, catalog in Postgres (Day 2)

- **What:** carts live in Redis (`cart:{id}:meta` and `cart:{id}:items` hashes) with a TTL (default 24 h) that every write pushes forward. Products, stock and prices stay in Postgres.
- **Why:** carts are short-lived, written often, and mostly abandoned. Redis gives cheap writes and automatic clean-up with TTL, with no cron job deleting old rows.
- **Trade-off:** a cart is lost if Redis loses data (no AOF in the dev setup). Acceptable for carts; orders (Day 3) go to Postgres, where durability matters.

## 10. One Lua script per cart write

- **What:** `add_to_cart` runs one Lua script that checks the cart exists, checks the idempotency key, checks `current + qty <= min(stock, per-line cap)` and the line count, then writes and refreshes the TTL.
- **Why:** "read, check, then write" from Node is a race: two parallel adds can both pass the check. Redis runs a script without interleaving other commands, so the check and write are one step. Test: 50 parallel adds on stock 7 add exactly 7.
- **Alternative:** `WATCH`/`MULTI` optimistic locking. It works but needs a retry loop and more round trips. Lua is simpler here.
- **Trade-off:** logic in Lua is harder to read and debug. Kept each script under 20 lines and tested every branch against a real Redis.

## 11. Idempotency keys for non-idempotent tools

- **What:** `create_cart` and `add_to_cart` take an optional `idempotency_key`. The key is stored with a fingerprint of the request (`product_id:qty`) in the same script as the write. Same key + same request = replay (no change, `idempotent_replay: true`). Same key + different request = error.
- **Why:** agents retry after timeouts, and the MCP client cannot know if the first call reached the server. Without a key, a retry adds the item twice.
- **Choices:** a failed call does not store the key (so a fixed retry can reuse it). The replay returns the cart as it is now, not a saved copy of the old response (simpler; the agent cares about the current cart). `update_cart_item` sets an exact quantity, so it is idempotent by design and needs no key.
- **Limit for now:** `create_cart` keys are global until OAuth (Day 4) gives each client its own key space.

## 12. No price in the cart, no stock reservation

- **What:** the cart stores only `product_id -> quantity`. `get_cart` reads live price and stock from Postgres and flags `insufficient_stock` or `product_removed` per line.
- **Why:** a stored price goes stale, and the agent would show the user a wrong total. Reserving stock at add time lets abandoned carts block real buyers.
- **Trade-off:** the total can change between "add" and "checkout". Day 3 fixes this at the right place: the approval request is bound to the exact total at checkout time, and stock is reserved only then.

## 13. Hash tags in Redis keys

- **What:** keys look like `cmcp:cart:{<id>}:items`. The `{...}` part decides the Redis Cluster slot.
- **Why:** a Lua script may only touch keys in one slot on a cluster. With the hash tag, all keys of one cart (meta, items, idempotency) are in the same slot, so the scripts work on a cluster without changes.

## 14. Checkout creates a pending order; only a human can approve it (Day 3)

- **What:** `checkout` saves an order in Postgres with status `pending_approval`, the exact lines and the total. There is no approve tool. Approval is `POST /api/orders/:id/approve`, protected by `APPROVER_API_KEY`, which the agent never gets.
- **Why:** the whole point is that the agent can ask but cannot say yes. If approval were an MCP tool, or a link with a token inside the tool result, the model (or a prompt injection in a product description) could approve on its own.
- **Alternative:** a signed approval link returned to the agent; an "approve" tool with a confirmation flag.
- **Trade-off:** one shared approver key is crude. Day 4 replaces it with OAuth scopes: agent tokens never get `orders:approve`.

## 15. The approval must repeat the exact amount

- **What:** the approve request carries `amount_minor` and `currency`. If they do not equal the locked total to the cent, the server answers 409 and changes nothing.
- **Why:** the human approves what they saw. If the order changed between showing and approving (or the UI has a bug), a mismatch is refused instead of charging a different amount.
- **Trade-off:** the client must send the amount back, a bit more work for the store UI.

## 16. Price locked at checkout, stock taken at approval

- **What:** order lines store the unit price at checkout time. Stock is reduced only when the human approves.
- **Why:** the human must approve a fixed number. Taking stock at checkout would let unapproved (maybe abandoned) orders block real buyers for 15 minutes.
- **Trade-off:** stock can run out between checkout and approval. Then the order becomes `failed` with a clear reason, and the agent is told to fix the cart and try again.

## 17. One transaction with row locks for approval

- **What:** `SELECT ... FROM orders WHERE id = $1 FOR UPDATE`, then `SELECT ... FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE`, check every line, update stock, set `confirmed`, commit.
- **Why:** parallel approvals (double click, retries) must confirm once. Two orders sharing products must not oversell. Locking products in id order means two transactions always lock in the same order, so they cannot deadlock.
- **Alternative:** `UPDATE products SET stock_qty = stock_qty - n WHERE stock_qty >= n` per line without locks, plus a rollback if one line fails. It works, but partial updates need a savepoint and the locking order is not fixed.
- **Tests:** 10 parallel approvals → 1 confirmed; 2 orders racing for stock 1 → 1 confirmed, 1 failed.

## 18. Checkout idempotency with unique indexes, not Redis

- **What:** `idempotency_key` is required for `checkout` and has a unique index. A second unique partial index allows only one `pending_approval` order per cart. If an insert hits the key index, we return the existing order as a replay; if it hits the cart index, we return a clear error with the pending order id.
- **Why:** the database decides the race, so 20 parallel retries create exactly one order without extra locks.
- **Trade-off:** keys are global until OAuth gives each client its own key space.

## 19. Lazy expiry with the database clock

- **What:** a pending order expires after `CHECKOUT_APPROVAL_TTL_SECONDS`. There is no cron job: `get_order_status`, `approve` and a new `checkout` of the same cart mark it `expired` when `approval_expires_at <= now()` (Postgres time).
- **Why:** no background worker to run or monitor; the database clock avoids clock skew between app servers.
- **Trade-off:** an expired order shows as `pending_approval` in raw SQL until someone reads it. Fine for an MVP; a reporting job can run the same UPDATE.

## 20. OAuth 2.1 by the MCP spec, with a built-in dev authorization server

- **What:** `/mcp` is an OAuth 2.1 protected resource. No token → 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"` (RFC 9728). The metadata names the authorization server. In `AUTH_MODE=dev` the app runs that server itself (client credentials, authorization code + PKCE S256, ES256 JWTs). In `AUTH_MODE=external` it only verifies tokens from a real identity provider through its JWKS URL. Production refuses dev mode.
- **Why:** the MCP spec says the MCP server is a resource server and the authorization server can be separate. Keeping them separate in code means switching to Auth0/Keycloak/Entra is a config change. The dev server makes `npm run demo` and the tests work with no account anywhere.
- **Alternative:** a static API key per client. Simpler, but no scopes, no expiry, no standard discovery, and MCP clients would not know how to get one.
- **Trade-off:** the dev server keeps its key in memory (restart = all tokens invalid, replicas do not share keys) and has no refresh tokens, revocation or dynamic client registration. Fine for local runs, and the reason production must use an external provider.

## 21. One scope per kind of action, checked before the MCP server runs

- **What:** `catalog:read`, `cart:read`, `cart:write`, `orders:read`, `orders:write`, `orders:approve`. A map in `src/auth/scopes.ts` gives each tool its scope. The controller reads the JSON-RPC body (one message or a batch) and answers **403 `insufficient_scope`** with the missing scope in `WWW-Authenticate`, so a client can ask for more (MCP "step-up" authorization). `initialize` and `tools/list` work with any valid token.
- **Why:** checking in one place, before any tool code, is easy to test and hard to forget. Listing all tools to every client lets an agent see what exists and which scope it would need.
- **Alternative:** check scopes inside each tool handler (easy to miss one), or hide tools the token cannot call (the client cannot discover what to ask for).
- **Safety net:** registering a tool that has no scope throws at startup, and a test compares the tool list with the map. Deny by default.

## 22. Two audiences: `/mcp` for agents, `/api` for the store app

- **What:** `/oauth/token` requires `resource` (RFC 8707). The token's `aud` is exactly that URL. `/mcp` accepts only `aud = PUBLIC_BASE_URL/mcp`; approve/reject accept only `aud = PUBLIC_BASE_URL/api` with `orders:approve`.
- **Why:** a token stolen from (or leaked by) the agent cannot be replayed against the approval API, and a token for some other service cannot be used here (no "confused deputy").
- **Agent vs approver:** they are different clients. `orders:approve` is not in `demo-agent`'s allowed scopes, so even if a prompt injection makes the agent ask for it, the authorization server refuses (`invalid_scope`). This replaces the Day 3 shared approver key.
- **Trade-off:** two token requests for a client that needs both surfaces. Only the human's back office needs `/api`, so in practice nobody pays it.

## 23. Scope grant = requested ∩ allowed

- **What:** a client gets the scopes it asked for that it is allowed to have. No scope asked = everything it is allowed. Unknown scope = `invalid_scope`. The token response always lists the granted scopes.
- **Why:** this is what RFC 6749 expects, and it is what the MCP SDK does on step-up: it asks for more, and the server decides.
- **Trade-off:** a client can get fewer scopes than it asked for without an error, so it must read `scope` in the response (the SDK does).

## 24. Own small agent loop and fetch-based adapters, no agent framework or vendor SDKs

- **What:** `src/agent/agent.ts` is about 200 lines: call the model, run the tool calls over MCP, add the results, repeat (max 8 steps). One `LlmProvider` interface with adapters for OpenAI (and any OpenAI-compatible local server), Anthropic and Gemini, each a single `fetch` call.
- **Why:** the demo agent exists to show the MCP server. A small loop is easy to read in an interview, easy to test with a fake `fetch`, and has no framework version churn. Tools come from `tools/list`, so the server stays the single source of truth.
- **Alternative:** LangChain / Vercel AI SDK / vendor SDKs. Less code for streaming and retries, but more dependencies and more magic between the model and the tools.
- **Trade-off:** no streaming and no provider-specific features (prompt caching, parallel tool call settings) yet.

## 25. A mock model as the default provider

- **What:** with no `LLM_PROVIDER`, the agent uses a rule-based mock that plans search → cart → checkout from the user text and the tool result text.
- **Why:** anyone can run the demo and the eval with no key and no cost, and CI runs the full agent loop against the real server on every push.
- **Trade-off:** the mock passing says the loop, tools and guards work. It says nothing about how well a real model picks products. That number stays "pending" until a real-model eval run.

## 26. The runtime, not the model, owns idempotency keys and retries

- **What:** for `create_cart`, `add_to_cart` and `checkout`, the runtime adds `idempotency_key = agent-<runId>-<toolCallId>` when the model did not send one. A thrown error (timeout, reset) is retried once with the same arguments. A tool error (`isError`) is not retried: it goes back to the model.
- **Why:** models forget optional fields, and they cannot know if a call that timed out was applied. The key makes "retry" safe; the eval case `network-retry` drops a real response and checks the cart has 2 items, not 4.
- **Trade-off:** a model that really wants two separate adds of the same item must use two tool calls (different ids), which is what models do anyway.

## 27. Measure prompt size in characters, cost only with real prices

- **What:** every run records the characters sent to the model (system + tool schemas + messages) and the provider's token counts. Cost = tokens × prices from `LLM_PRICE_INPUT_PER_MTOK` / `LLM_PRICE_OUTPUT_PER_MTOK`; with no prices, cost is `null` ("unknown").
- **Why:** prices change often and a hard-coded table goes stale silently. Characters are provider-independent and showed the main cost driver: the 7.5k-character tool schemas + system prompt are sent again on every step.
- **Trade-off:** characters are not tokens; real token counts need a real provider run.

## 28. The approver's inbox is a REST endpoint with the approve scope (Day 6)

- **What:** `GET /api/orders/pending` lists orders waiting for a human, oldest first, with their locked lines and total. It needs `orders:approve` on the `/api` audience, the same as approve and reject. Before reading, it marks expired orders (same lazy expiry as decision 19), and it loads a page in two queries (orders, then all their lines with `order_id = ANY($1)`).
- **Why:** whoever can see the queue is whoever can decide it, so one scope is enough. `orders:read` is not enough on purpose: the list shows every customer's order, not one order the caller already knows the id of.
- **Alternative:** an MCP tool, or `GET /api/orders?status=pending_approval` with a filter. A tool would show the queue to agents; a general filter would need rules for every status and scope.
- **Trade-off:** `LIMIT` only, no cursor. A store with more than 50 orders waiting has a bigger problem than paging.

## 29. The demo store runs everything on its server

- **What:** pages are server components and the browser only calls the store's own JSON route handlers. The store holds two OAuth clients: `demo-agent` (token for `/mcp`, used by the chat) and `demo-approver` (token for `/api` with `orders:approve`, used by the approvals page). Tokens are cached until 30 s before they expire, shared by parallel requests, and fetched again once after a 401.
- **Why:** no API key, client secret or access token in the browser bundle. The agent and the approver stay two different clients, so the trust line from decision 22 is the same in the browser demo as in the terminal demo.
- **Alternative:** authorization code + PKCE in the browser with the public `demo-web` client. That is the right design for a real staff login, but it needs a login page and session handling that would hide the point of the demo.
- **Trade-off:** the demo has no staff login, so anyone who can open `/approvals` can approve. Written in the README as a demo-only shortcut and the next step on the roadmap.

## 30. The chat reuses the agent loop from `src/agent`, built with webpack

- **What:** `web/src/lib/chat.ts` imports `runAgent` and `providerFromEnv` from `../src/agent`. The browser sends only `{ message, history }` (text turns, max 12, validated); tool results never come from the browser. The tool executor gets its own token and connects to `${API_URL}/mcp` directly instead of using the SDK's OAuth discovery.
- **Why:** one agent loop means the CLI, the eval and the store behave the same, and the store adds no second copy to keep in sync. Direct token instead of discovery because in Docker the store reaches the API at `http://api:3000`, while the token audience must be the API's public URL (`http://localhost:3000/mcp`). Discovery would compare those and fail.
- **Gotcha found:** Turbopack (the Next.js 16 default) does not resolve `./llm/types.js` to `types.ts`, which NodeNext code needs. Fixed with `next build --webpack` and `resolve.extensionAlias`. In Docker, `/app/node_modules` links to `web/node_modules` so the shared code's type imports resolve.
- **Trade-off:** the web image is built from the repo root (it needs `src/agent`), and the web build is slower than with Turbopack.

## 31. Idempotency keys come from the click, not the server

- **What:** each "Add to cart" and "Check out" click makes one key in the browser (`web-<uuid>`). The route handler validates it and derives the API keys from it (`<key>:cart`, `<key>:add`).
- **Why:** a retried request (double click, flaky network) carries the same key, so the cart and the order are written once, like the agent's retries (decision 26). A key made on the server per request would be new on every retry and protect nothing.
- **Trade-off:** a client can choose its own key, so keys must stay scoped and validated (8-100 safe characters, checked on both sides).

## 32. A basic CSRF guard on the store's JSON routes

- **What:** every POST/PATCH route handler refuses a body that is not `application/json`, and refuses a request whose `Origin` header is a different host (403). The cart cookie is httpOnly and `SameSite=Lax`.
- **Why:** the approvals handler acts with the approver's token, so a cross-site form post must not reach it. Plain HTML forms cannot send JSON without a CORS preflight, which the store never allows.
- **Alternative:** Next.js Server Actions (they check the origin for you), or CSRF tokens. Route handlers kept the logic as plain functions that are easy to unit test.
- **Trade-off:** this is a demo guard, not a login. It stops other sites, not people who can open the store.

## 33. Record the demo store in a real browser, and keep the script

- **What:** `tools/record-web-demo.mjs` drives the running store with puppeteer-core and Chrome (search, chat buys, approve the exact total), takes screenshots at each step and turns them into `docs/demo-store.gif` with ffmpeg (palette, 10 fps, about 200 KB).
- **Why:** the first browser run found a crash that 151 green tests missed (the chat broke on the first message in Chrome 158). The script is the only check that renders React in a browser.
- **Alternative:** Playwright with video recording. puppeteer-core was already a dev dependency for the terminal GIF, so no new tool.
- **Trade-off:** it is not in CI yet (CI has no Chrome step), so it only runs when someone records the GIF. A browser e2e job in CI is the next step if the web app grows.

## 34. Carts and orders belong to the token's `sub` (Day 7)

- **What:** the `sub` of the access token is the owner. A cart stores it in `cart:{id}:meta` (field `owner`), and every cart Lua script checks it in the same step as the write. An order stores it in `orders.owner_sub` (new migration). Every MCP tool and REST route passes the owner down to the service.
- **Why:** before Day 7, anyone with the right scope and a `cart_id` or `order_id` could use that cart or order. The ids are random UUIDs, but ids leak (logs, screenshots, a prompt injection that asks the agent to print them).
- **Not found, not forbidden:** another user's cart or order gives the same answer as an id that does not exist (`cart_not_found`, `order_not_found`, HTTP 404). A 403 would tell a caller that the id is real.
- **Owner = `sub`, not the client:** the same user can use a cart from the agent (MCP) and from the store app (REST). Two users of the same client do not share carts.
- **Trade-off:** with client credentials, `sub` is the client id, so all tokens of `demo-agent` are one user. That is right for a server agent that shops for one account. A multi-user agent must get a token per user (authorization code), which is what the MCP spec expects. Carts made before Day 7 have no owner, so nobody can use them; they expire after `CART_TTL_SECONDS`.

## 35. Idempotency keys per user

- **What:** `create_cart` keys are stored under the owner (`idem:create_cart:<hash of sub>:<key>`). The checkout unique index is now `(owner_sub, idempotency_key)` instead of `idempotency_key` alone, and the replay lookup filters by owner.
- **Why:** with global keys, user B could send user A's `cart_id` and key to checkout and get A's order back as a "replay". Also, two users who pick the same key (for example `retry-1`) blocked each other. Decisions 11 and 18 said this would wait for OAuth; OAuth is here now.
- **Gotcha found:** after the new index, a race of 20 checkouts with one key could get the error of the "one pending order per cart" index instead of the key index. On both unique errors we now look for our key first and answer as a replay.

## 36. The REST cart and order API uses the same tokens and scopes as the MCP tools

- **What:** `/api/carts` (create, get, add, update) and `POST /api/orders`, `GET /api/orders/:id` need a bearer token for `PUBLIC_BASE_URL/api`, with the scope of the matching tool (`cart:read`, `cart:write`, `orders:write`, `orders:read`). One decorator, `@Protected(scope)`, adds the token check and the rate limit. The catalog stays public.
- **Why:** an open REST cart API next to a protected MCP endpoint is a back door: the same carts and orders, with no token at all.
- **Approver reads any order:** a token with `orders:approve` can read every order. The store app must show the exact total before a human approves it, and the approver is the store's back office, not a shopper.
- **Trade-off:** the store app needs a token for every cart call. The demo store uses the agent's client for now (decision 38); a real store needs the PKCE sign-in (`demo-web`).

## 37. Rate limit: fixed window in Redis, one key per owner and window

- **What:** `POST /mcp` and the REST cart and order routes count requests per token owner (resource + client + `sub`) in a Redis key per window: `INCR` and `PEXPIREAT <end of window + 1 s>` in one `MULTI`. Over `RATE_LIMIT_MAX` (default 300 per 60 s) the answer is HTTP 429 with `Retry-After` (seconds to the end of the window). On `/mcp` the limit is checked after the token and before the scope check, so no tool code runs.
- **Why fixed window:** it is two commands, one key and easy to test with a fake clock. It is correct under parallel calls (`INCR` is atomic; a test sends 50 parallel hits with limit 7 and exactly 7 pass) and shared by all replicas. A sliding window (sorted set or two weighted windows) needs a Lua script and more memory per caller, and the only gain is a smoother edge.
- **Why not a Lua script:** the expiry is an absolute time (the end of the window), so setting it again on every request is safe, and a `MULTI` makes sure a key never lives without one.
- **Why per owner, not per token string:** a client with client credentials can get a new token at any time. If the key were the token, a new token would reset the budget. A test checks that it does not.
- **Trade-off:** a client can send up to 2 × the limit around the edge of a window (end of one window + start of the next). Only requests with a valid token are counted; there is no per-IP limit yet for `/oauth/token` or requests without a token. The window uses the app clock, so replicas with very different clocks can disagree a little about where a window starts.

## 38. The demo store's cart calls use the agent's client, with an /api audience (Day 7)

- **What:** the store's server gets a third token: client `demo-agent`, audience `PUBLIC_BASE_URL/api`, scopes `cart:read cart:write orders:read orders:write`. `StoreApi` sends it on every cart and checkout call; approver calls keep the approver token; catalog calls send none.
- **Why:** after decision 36 the store's cart calls got 401. The chat fills a cart over MCP as `demo-agent`, and the cart page must open that cart, so the store must act as the same `sub`.
- **Alternative:** PKCE sign-in for shoppers (`demo-web`), so each visitor has their own `sub`. Right for a real store, but it adds a login page and a session store to a demo whose point is the agent and the approval.
- **Trade-off:** every visitor of the demo is one shopper and shares one rate-limit budget (300 calls a minute). The README says so. The agent client still can never get `orders:approve`, whatever the audience.
