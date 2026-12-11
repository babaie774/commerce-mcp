import { describe, expect, it, vi } from 'vitest';
import { scrollToEnd } from './scroll';

describe('scrollToEnd', () => {
  it('returns undefined even when scrollIntoView returns a Promise (Chrome 158+)', () => {
    const scrollIntoView = vi.fn(() => Promise.resolve()) as unknown as Element['scrollIntoView'];
    const result: unknown = scrollToEnd({ scrollIntoView });
    expect(result).toBeUndefined();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
  });

  it('does nothing without an element', () => {
    expect(() => scrollToEnd(null)).not.toThrow();
  });
});
