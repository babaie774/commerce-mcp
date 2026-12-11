import { ApprovalCard } from '@/components/approval-card';
import { pendingOrders } from '@/lib/page-data';
import type { Order } from '@/lib/types';

export default async function ApprovalsPage() {
  let orders: Order[];
  try {
    orders = await pendingOrders();
  } catch (e) {
    return (
      <p role="alert" className="rounded-lg border border-garnet/30 bg-garnet-soft p-4 text-garnet">
        Could not load pending orders: {(e as Error).message}
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-serif text-2xl">Orders waiting for you</h1>
        <p className="mt-1 max-w-prose text-ink-soft">
          The assistant can place an order but cannot approve it. Check each total. Approving takes
          the stock; nothing happens until you do.
        </p>
      </div>
      {orders.length === 0 ? (
        <p className="rounded-lg border border-line bg-white p-6 text-ink-soft">
          No orders are waiting. Ask the assistant to buy something, or check out your cart.
        </p>
      ) : (
        orders.map((o) => <ApprovalCard key={o.order_id} order={o} />)
      )}
    </div>
  );
}
