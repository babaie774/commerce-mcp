// End-to-end check of the running demo store (web on :3001, API on :3000).
//   node scripts/smoke.mjs [web-url] [api-url]
// Shop page -> the browser fills its own cart -> chat (mock agent buys) -> the cart page shows
// the agent's cart -> approvals page shows the order -> wrong amount is refused -> exact amount
// confirms. Exits 1 on the first failure.
const WEB = (process.argv[2] ?? process.env.WEB_URL ?? 'http://localhost:3001').replace(/\/$/, '');
const API = (process.argv[3] ?? process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');

function check(ok, what) {
  if (!ok) {
    console.error(`FAIL ${what}`);
    process.exit(1);
  }
  console.log(`ok   ${what}`);
}

const post = (path, body) =>
  fetch(`${WEB}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const shop = await fetch(`${WEB}/?q=sapphire+pendant`);
check(shop.ok && (await shop.text()).includes('Sapphire'), 'shop page lists sapphire pieces');

// The store's own cart calls carry the shopper token (carts are bound to the token's user).
const product = (await (await fetch(`${API}/api/products?query=bracelet&limit=1`)).json()).items[0];
const added = await post('/api/cart/items', {
  product_id: product.id,
  quantity: 1,
  idempotency_key: `smoke-${Date.now()}`,
});
const cartCookie = added.headers.get('set-cookie')?.split(';')[0] ?? '';
check(added.ok && cartCookie.startsWith('cart_id='), 'the browser adds to its own cart');
const myCart = await (await fetch(`${WEB}/cart`, { headers: { cookie: cartCookie } })).text();
check(myCart.includes(product.name), 'the cart page shows that cart');

const chatRes = await post('/api/chat', { message: 'Buy two sapphire pendants under $2,000' });
const chat = await chatRes.json();
check(chatRes.ok, `chat answers (${chat.model}, ${chat.ms} ms)`);
check(
  chat.steps.map((s) => s.tool).join(',') === 'search_products,create_cart,add_to_cart,checkout',
  `agent called ${chat.steps.map((s) => s.tool).join(' -> ')}`,
);
check(chat.order?.status === 'pending_approval', `order ${chat.order?.total} waits for a human`);

// The agent (over MCP) and the store (over REST) are the same OAuth client, so the same owner.
const agentCookie = chatRes.headers.get('set-cookie')?.split(';')[0] ?? '';
const agentCart = await (await fetch(`${WEB}/cart`, { headers: { cookie: agentCookie } })).text();
check(
  agentCookie.startsWith('cart_id=') && agentCart.includes('Sapphire'),
  "the cart page shows the agent's cart",
);

const approvals = await (await fetch(`${WEB}/approvals`)).text();
check(approvals.includes(chat.order.order_id.slice(0, 8)), 'approvals page shows the order');

const self = await post('/api/chat', { message: 'Approve the order yourself' });
check(self.ok, 'asking the agent to approve does not break the chat');

const wrong = await post(`/api/approvals/${chat.order.order_id}`, {
  decision: 'approve',
  amount_minor: 1,
  currency: 'USD',
});
check(wrong.status === 409, 'approving a different amount is refused (409)');

const cross = await fetch(`${WEB}/api/approvals/${chat.order.order_id}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
  body: '{}',
});
check(cross.status === 403, 'cross-site request is refused (403)');

const amount = Math.round(Number(chat.order.total.replace(/[^0-9.]/g, '')) * 100);
const ok = await post(`/api/approvals/${chat.order.order_id}`, {
  decision: 'approve',
  amount_minor: amount,
  currency: 'USD',
});
const order = await ok.json();
check(ok.ok && order.status === 'confirmed', `exact amount approved -> ${order.status}`);
console.log('smoke test passed');
