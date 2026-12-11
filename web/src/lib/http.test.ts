import { describe, expect, it, vi } from 'vitest';
import { checkRequest, toErrorResult } from './http';
import { ApiError } from './store-api';

const req = (headers: Record<string, string>) =>
  new Request('http://shop.test/api/checkout', { method: 'POST', headers, body: '{}' });

describe('checkRequest (CSRF guard)', () => {
  it('accepts same-origin JSON and JSON with no Origin header', () => {
    expect(
      checkRequest(
        req({ 'content-type': 'application/json', host: 'shop.test', origin: 'http://shop.test' }),
      ),
    ).toBeNull();
    expect(
      checkRequest(req({ 'content-type': 'application/json; charset=utf-8', host: 'shop.test' })),
    ).toBeNull();
  });

  it('refuses form posts, other origins and broken Origin headers', () => {
    expect(
      checkRequest(req({ 'content-type': 'application/x-www-form-urlencoded', host: 'shop.test' })),
    ).toBe('Send JSON.');
    expect(checkRequest(req({ 'content-type': 'text/plain', host: 'shop.test' }))).toBe(
      'Send JSON.',
    );
    expect(
      checkRequest(
        req({ 'content-type': 'application/json', host: 'shop.test', origin: 'http://evil.test' }),
      ),
    ).toBe('Cross-site request refused.');
    expect(
      checkRequest(req({ 'content-type': 'application/json', host: 'shop.test', origin: 'null' })),
    ).toBe('Bad Origin header.');
  });
});

describe('toErrorResult', () => {
  it('keeps 4xx API errors and hides everything else behind a 502', () => {
    expect(toErrorResult(new ApiError(409, 'amount_mismatch', 'No match'))).toEqual({
      status: 409,
      body: { code: 'amount_mismatch', message: 'No match' },
    });
    expect(toErrorResult(new ApiError(500, 'api_error', 'boom')).status).toBe(502);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = toErrorResult(new Error('connect ECONNREFUSED 10.0.0.5:3000'));
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toContain('10.0.0.5');
    spy.mockRestore();
  });
});
