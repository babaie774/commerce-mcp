import { describe, expect, it } from 'vitest';
import { checkToolScopes, MCP_SCOPES, parseScopes, SCOPES, TOOL_SCOPES } from './scopes.js';

const call = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } });

describe('tool scopes', () => {
  it('maps every tool to one scope and never exposes orders:approve over MCP', () => {
    expect(Object.keys(TOOL_SCOPES)).toHaveLength(8);
    expect(MCP_SCOPES).not.toContain(SCOPES.ordersApprove);
  });

  it('allows non-call methods for any valid token', () => {
    expect(checkToolScopes({ method: 'initialize' }, [])).toEqual({ ok: true });
    expect(checkToolScopes({ method: 'tools/list' }, [])).toEqual({ ok: true });
    expect(checkToolScopes(undefined, [])).toEqual({ ok: true });
  });

  it('needs the tool scope for tools/call', () => {
    expect(checkToolScopes(call('search_products'), ['catalog:read'])).toEqual({ ok: true });
    expect(checkToolScopes(call('checkout'), ['catalog:read', 'cart:write'])).toEqual({
      ok: false,
      missing: ['orders:write'],
    });
  });

  it('checks every message of a batch and lists each missing scope once', () => {
    const batch = [call('add_to_cart'), call('create_cart'), call('get_order_status')];
    expect(checkToolScopes(batch, ['catalog:read'])).toEqual({
      ok: false,
      missing: ['cart:write', 'orders:read'],
    });
  });

  it('leaves unknown tool names to the MCP server (it answers "not found")', () => {
    expect(checkToolScopes(call('drop_tables'), [])).toEqual({ ok: true });
    expect(checkToolScopes(call('__proto__'), [])).toEqual({ ok: true });
  });

  it('parses scope strings and arrays', () => {
    expect(parseScopes('a  b c')).toEqual(['a', 'b', 'c']);
    expect(parseScopes(['a', 1, 'b'])).toEqual(['a', 'b']);
    expect(parseScopes(undefined)).toEqual([]);
  });
});
