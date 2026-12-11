const LABELS: Record<string, string> = {
  yellow_gold: 'Yellow gold',
  white_gold: 'White gold',
  rose_gold: 'Rose gold',
  silver: 'Silver',
  platinum: 'Platinum',
};

export const metalLabel = (m: string) => LABELS[m] ?? m;

/** "in 12 min" / "expired", from an ISO time. */
export function timeLeft(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  if (!(ms > 0)) return 'expired';
  const min = Math.floor(ms / 60_000);
  return min >= 1 ? `in ${min} min` : 'in under a minute';
}
