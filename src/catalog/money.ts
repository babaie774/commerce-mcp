const formatters = new Map<string, Intl.NumberFormat>();

export function formatMoney(amountMinor: number, currency: string): string {
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    formatters.set(currency, f);
  }
  return f.format(amountMinor / 100);
}

/** Converts a major-unit amount (e.g. 19.99) to minor units without float drift. */
export function toMinor(major: number): number {
  return Math.round(major * 100);
}
