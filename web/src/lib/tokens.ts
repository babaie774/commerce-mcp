export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TokenSourceOptions {
  /** The authorization server's token endpoint, as this server can reach it. */
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  /** RFC 8707 resource. Becomes the token audience, e.g. https://api.example.com/api */
  resource: string;
  scope?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Refresh this many ms before the token really expires, so a request never carries a dead one. */
const EARLY_MS = 30_000;

/**
 * Gets an access token with the client credentials grant and keeps it until shortly before
 * it expires. Parallel callers share one request. Lives on the server only: the client
 * secret and the token never reach the browser.
 */
export class TokenSource {
  private cached: { token: string; expiresAt: number } | null = null;
  private inflight: Promise<string> | null = null;
  private readonly fetch: FetchLike;
  private readonly now: () => number;

  constructor(private readonly opts: TokenSourceOptions) {
    this.fetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.now = opts.now ?? Date.now;
  }

  async get(): Promise<string> {
    if (this.cached && this.cached.expiresAt - EARLY_MS > this.now()) return this.cached.token;
    this.inflight ??= this.request().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /** Forget the token, e.g. after a 401 (the dev server keeps keys in memory, so a restart kills tokens). */
  invalidate(): void {
    this.cached = null;
  }

  private async request(): Promise<string> {
    const { clientId, clientSecret, resource, scope } = this.opts;
    const res = await this.fetch(this.opts.tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        resource,
        ...(scope ? { scope } : {}),
      }).toString(),
      cache: 'no-store',
    });
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: unknown;
      expires_in?: unknown;
      error?: unknown;
    };
    if (!res.ok || typeof body.access_token !== 'string') {
      // Never include the secret or a token in the message.
      throw new Error(
        `Token request for ${clientId} failed: HTTP ${res.status} ${typeof body.error === 'string' ? body.error : ''}`.trim(),
      );
    }
    const ttl = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
    this.cached = { token: body.access_token, expiresAt: this.now() + ttl * 1000 };
    return body.access_token;
  }
}
