/**
 * Opaque cursor for search pagination. It encodes the offset plus a hash of the
 * filters, so a cursor cannot be reused with different filters by mistake.
 */
import { createHash } from 'node:crypto';

export function filtersKey(filters: object): string {
  return createHash('sha256').update(JSON.stringify(filters)).digest('hex').slice(0, 12);
}

export function encodeCursor(offset: number, key: string): string {
  return Buffer.from(`${offset}:${key}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string, key: string): number {
  const raw = Buffer.from(cursor, 'base64url').toString('utf8');
  const [offsetStr, cursorKey] = raw.split(':');
  const offset = Number(offsetStr);
  if (!Number.isInteger(offset) || offset < 0 || cursorKey !== key) {
    throw new InvalidCursorError();
  }
  return offset;
}

export class InvalidCursorError extends Error {
  constructor() {
    super('Invalid or expired cursor. Run the search again without a cursor.');
  }
}
