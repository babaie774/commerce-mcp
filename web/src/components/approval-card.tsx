'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { timeLeft } from '@/lib/format';
import type { Order } from '@/lib/types';
import { postJson } from './post-json';

const RESULT_VISIBLE_MS = 2500;

export function ApprovalCard({ order }: { order: Order }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Order | null>(null);
  const [error, setError] = useState('');

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError('');
    const res = await postJson<Order>(`/api/approvals/${order.order_id}`, body);
    setBusy(false);
    if (res.ok) {
      setDone(res.data);
      // Refreshing at once removes this card from the queue before the person sees the
      // result. Show "Confirmed" / "Rejected" first, then refresh the queue and the counts.
      setTimeout(() => router.refresh(), RESULT_VISIBLE_MS);
    } else setError(res.message);
  }

  const result = done ? RESULT[done.status] : null;

  return (
    <article className="overflow-hidden rounded-lg border border-line bg-white">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line px-5 py-4">
        <div>
          <p className="text-sm text-ink-soft">
            Order {order.order_id.slice(0, 8)}, expires {timeLeft(order.approval_expires_at)}
          </p>
          <p className="money font-serif text-4xl text-ink">{order.total.display}</p>
        </div>
        {result ? (
          <p role="status" className={`rounded-md px-3 py-2 font-medium ${result.className}`}>
            {result.text}
            {done?.failure_reason && done.status === 'failed' ? `: ${done.failure_reason}` : ''}
          </p>
        ) : (
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => send({ decision: 'reject', reason: 'rejected in the demo store' })}
              className="rounded-md border border-garnet px-4 py-2 font-medium text-garnet hover:bg-garnet-soft disabled:opacity-50"
            >
              Reject
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                send({
                  decision: 'approve',
                  amount_minor: order.total.amount_minor,
                  currency: order.total.currency,
                })
              }
              className="money rounded-md bg-ok px-4 py-2 font-medium text-white hover:bg-ok/90 disabled:opacity-50"
            >
              Approve {order.total.display}
            </button>
          </div>
        )}
      </div>
      <table className="w-full text-sm">
        <caption className="sr-only">Items in this order</caption>
        <thead className="text-left text-ink-soft">
          <tr>
            <th className="px-5 py-2 font-normal">Item</th>
            <th className="px-2 py-2 text-right font-normal">Qty</th>
            <th className="px-2 py-2 text-right font-normal">Price</th>
            <th className="px-5 py-2 text-right font-normal">Line total</th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((i) => (
            <tr key={i.product_id} className="border-t border-line">
              <td className="px-5 py-2">
                {i.name} <span className="text-xs text-ink-soft">{i.sku}</span>
              </td>
              <td className="money px-2 py-2 text-right">{i.quantity}</td>
              <td className="money px-2 py-2 text-right">{i.unit_price.display}</td>
              <td className="money px-5 py-2 text-right">{i.line_total.display}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {error ? (
        <p role="alert" className="border-t border-line bg-garnet-soft px-5 py-2 text-garnet">
          {error}
        </p>
      ) : null}
    </article>
  );
}

const RESULT: Record<string, { text: string; className: string }> = {
  confirmed: { text: 'Approved, stock reserved', className: 'bg-ok-soft text-ok' },
  rejected: { text: 'Rejected', className: 'bg-garnet-soft text-garnet' },
  failed: { text: 'Could not confirm', className: 'bg-garnet-soft text-garnet' },
  expired: { text: 'Expired', className: 'bg-mist text-ink-soft' },
};
