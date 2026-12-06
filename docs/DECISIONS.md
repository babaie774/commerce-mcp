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
