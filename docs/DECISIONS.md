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
