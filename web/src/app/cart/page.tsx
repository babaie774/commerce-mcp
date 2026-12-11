import Link from 'next/link';
import { CartView } from '@/components/cart-view';
import { currentCart } from '@/lib/page-data';

export default async function CartPage() {
  let cart;
  try {
    cart = await currentCart();
  } catch (e) {
    return (
      <p role="alert" className="rounded-lg border border-garnet/30 bg-garnet-soft p-4 text-garnet">
        Could not load the cart: {(e as Error).message}
      </p>
    );
  }
  if (!cart || cart.items.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-white p-6">
        <h1 className="font-serif text-2xl">Your cart is empty</h1>
        <p className="mt-2 text-ink-soft">
          Add pieces from the{' '}
          <Link className="underline" href="/">
            shop
          </Link>
          , or ask the assistant to find and buy something for you.
        </p>
      </div>
    );
  }
  return <CartView cart={cart} />;
}
