'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from './post-json';

export function AddToCartButton({
  productId,
  disabled,
}: {
  productId: string;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'busy' | 'added' | 'error'>('idle');
  const [error, setError] = useState('');

  async function add() {
    setState('busy');
    // One key per click: if the request is retried, the item is added once.
    const res = await postJson('/api/cart/items', {
      product_id: productId,
      quantity: 1,
      idempotency_key: `web-${crypto.randomUUID()}`,
    });
    if (res.ok) {
      setState('added');
      router.refresh();
    } else {
      setState('error');
      setError(res.message);
    }
  }

  return (
    <div className="flex w-32 flex-col items-end">
      <button
        type="button"
        onClick={add}
        disabled={disabled || state === 'busy'}
        className="rounded-md border border-ink px-3 py-1.5 text-sm font-medium hover:bg-ink hover:text-white disabled:cursor-not-allowed disabled:border-line disabled:text-ink-soft disabled:hover:bg-transparent"
      >
        {disabled
          ? 'Sold out'
          : state === 'busy'
            ? 'Adding…'
            : state === 'added'
              ? 'Add another'
              : 'Add to cart'}
      </button>
      {state === 'error' ? (
        <span className="mt-1 text-right text-xs text-garnet">{error}</span>
      ) : null}
      {state === 'added' ? <span className="mt-1 text-xs text-ok">In your cart</span> : null}
    </div>
  );
}
