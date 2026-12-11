/** Shapes the web app reads from the API. Kept small: only the fields the pages use. */

export interface Money {
  amount_minor: number;
  currency: string;
  display: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  brand: string;
  category: string;
  metal: string;
  purity: string;
  gemstone: string | null;
  price: Money;
  in_stock: boolean;
}

export interface SearchResult {
  items: Product[];
  total: number;
  match_mode: 'none' | 'all_terms' | 'any_terms';
  next_cursor: string | null;
}

export interface CartLine {
  product_id: string;
  sku: string | null;
  name: string | null;
  quantity: number;
  unit_price: Money | null;
  line_total: Money | null;
  available_qty: number;
  issue: 'insufficient_stock' | 'product_removed' | null;
}

export interface Cart {
  cart_id: string;
  items: CartLine[];
  item_count: number;
  subtotal: Money;
  has_issues: boolean;
  expires_at: string;
}

export type OrderStatus = 'pending_approval' | 'confirmed' | 'rejected' | 'expired' | 'failed';

export interface Order {
  order_id: string;
  cart_id: string;
  status: OrderStatus;
  items: Array<{
    product_id: string;
    sku: string;
    name: string;
    quantity: number;
    unit_price: Money;
    line_total: Money;
  }>;
  total: Money;
  approval_expires_at: string;
  decided_at: string | null;
  failure_reason: string | null;
  created_at: string;
}
