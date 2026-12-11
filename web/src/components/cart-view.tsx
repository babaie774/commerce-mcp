'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Cart, Order } from '@/lib/types';
import { postJson } from './post-json';

export function CartView({ cart }: { cart: Cart }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<Order | null>(null);

  async function setQty(productId: string, quantity: number) {
    setBusy(true);
    setError('');
    const res = await postJson('/api/cart/items', { product_id: productId, quantity }, 'PATCH');
    if (!res.ok) setError(res.message);
    setBusy(false);
    router.refresh();
  }

  async function checkout() {
    setBusy(true);
    setError('');
    const res = await postJson<Order>('/api/checkout', {
      idempotency_key: `web-${crypto.randomUUID()}`,
    });
    if (res.ok) setOrder(res.data);
    else setError(res.message);
    setBusy(false);
    router.refresh();
  }

  if (order) {
    return (
      <div className="rounded-lg border border-gold/40 bg-gold-soft p-6">
        <h1 className="font-serif text-2xl">Order placed, waiting for approval</h1>
        <p className="mt-2">
          Total <span className="money font-semibold">{order.total.display}</span>. Nothing is
          charged and no stock is taken until a person approves this exact amount.
        </p>
        <Link
          href="/approvals"
          className="mt-4 inline-block rounded-md bg-ink px-4 py-2 font-medium text-white"
        >
          Open approvals
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="font-serif text-2xl">Your cart</h1>
      <ul className="divide-y divide-line rounded-lg border border-line bg-white">
        {cart.items.map((l) => (
          <li key={l.product_id} className="flex flex-wrap items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-serif text-lg">{l.name ?? 'Removed product'}</p>
              <p className="text-sm text-ink-soft">
                {l.sku}
                {l.unit_price ? `, ${l.unit_price.display} each` : ''}
              </p>
              {l.issue ? (
                <p className="text-sm text-garnet">
                  {l.issue === 'insufficient_stock'
                    ? `Only ${l.available_qty} left. Lower the quantity to check out.`
                    : 'This product is no longer sold. Remove it to check out.'}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-1" aria-label={`Quantity of ${l.name ?? l.sku}`}>
              <QtyButton
                label="Remove one"
                disabled={busy}
                onClick={() => setQty(l.product_id, l.quantity - 1)}
              >
                −
              </QtyButton>
              <span className="money w-8 text-center">{l.quantity}</span>
              <QtyButton
                label="Add one"
                disabled={busy}
                onClick={() => setQty(l.product_id, l.quantity + 1)}
              >
                +
              </QtyButton>
            </div>
            <p className="money w-28 text-right">{l.line_total?.display ?? '—'}</p>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-white px-4 py-4">
        <p>
          Subtotal <span className="money ml-2 text-xl font-semibold">{cart.subtotal.display}</span>
          <span className="ml-2 text-sm text-ink-soft">live prices, no tax or shipping</span>
        </p>
        <button
          type="button"
          onClick={checkout}
          disabled={busy || cart.has_issues}
          className="rounded-md bg-ink px-5 py-2 font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Working…' : 'Check out'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-garnet">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function QtyButton(props: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className="h-8 w-8 rounded-md border border-line text-lg leading-none hover:border-ink disabled:opacity-50"
    >
      {props.children}
    </button>
  );
}
