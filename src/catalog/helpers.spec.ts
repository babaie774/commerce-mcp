import { describe, expect, it } from 'vitest';
import { toOrQuery } from './catalog.service.js';
import { decodeCursor, encodeCursor, filtersKey, InvalidCursorError } from './cursor.js';
import { formatMoney, toMinor } from './money.js';

describe('money', () => {
  it('formats minor units as USD', () => {
    expect(formatMoney(129999, 'USD')).toBe('$1,299.99');
    expect(formatMoney(0, 'USD')).toBe('$0.00');
  });

  it('converts major to minor units without float drift', () => {
    expect(toMinor(19.99)).toBe(1999);
    expect(toMinor(0.1 + 0.2)).toBe(30);
    expect(toMinor(1234.565)).toBe(123457);
  });
});

describe('cursor', () => {
  const key = filtersKey({ category: 'ring', sort: 'price_asc' });

  it('round-trips the offset', () => {
    expect(decodeCursor(encodeCursor(40, key), key)).toBe(40);
  });

  it('rejects a cursor made for different filters', () => {
    const other = filtersKey({ category: 'chain', sort: 'price_asc' });
    expect(() => decodeCursor(encodeCursor(10, key), other)).toThrow(InvalidCursorError);
  });

  it('rejects garbage and negative offsets', () => {
    expect(() => decodeCursor('not-a-cursor', key)).toThrow(InvalidCursorError);
    expect(() => decodeCursor(Buffer.from(`-5:${key}`).toString('base64url'), key)).toThrow(
      InvalidCursorError,
    );
  });
});

describe('toOrQuery', () => {
  it('keeps only safe word characters', () => {
    expect(toOrQuery("Diamond ring, for my wife! (it's ok) & | ! :*")).toBe(
      'diamond | ring | for | my | wife | it | s | ok',
    );
  });

  it('returns null when nothing usable is left', () => {
    expect(toOrQuery('!!! ???')).toBeNull();
  });

  it('dedupes and caps at 12 words', () => {
    const many = Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ');
    expect(toOrQuery(`gold gold ${many}`)?.split(' | ')).toHaveLength(12);
  });
});
