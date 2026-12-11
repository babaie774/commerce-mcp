// End-to-end check of the running demo store (web on :3001, API on :3000).
//   node scripts/smoke.mjs [web-url]
// Shop page -> chat (mock agent buys) -> approvals page shows the order -> wrong amount is
// refused -> exact amount confirms. Exits 1 on the first failure.
const WEB = (process.argv[2] ?? process.env.WEB_URL ?? 'http://localhost:3001').replace(/\/$/, '');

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

const chatRes = await post('/api/chat', { message: 'Buy two sapphire pendants under $2,000' });
const chat = await chatRes.json();
check(chatRes.ok, `chat answers (${chat.model}, ${chat.ms} ms)`);
check(
  chat.steps.map((s) => s.tool).join(',') === 'search_products,create_cart,add_to_cart,checkout',
  `agent called ${chat.steps.map((s) => s.tool).join(' -> ')}`,
);
check(chat.order?.status === 'pending_approval', `order ${chat.order?.total} waits for a human`);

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
