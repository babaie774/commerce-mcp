import { ApiError } from './store-api';

/**
 * Basic CSRF guard for the JSON route handlers: the body must be JSON (a cross-site form
 * cannot send that without a CORS preflight, which we never allow), and when the browser
 * sends Origin it must be this host. Returns an error message, or null when the request is fine.
 */
export function checkRequest(req: Request): string | null {
  const type = req.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) return 'Send JSON.';
  const origin = req.headers.get('origin');
  if (origin) {
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return 'Bad Origin header.';
    }
    if (!host || originHost !== host) return 'Cross-site request refused.';
  }
  return null;
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}

export interface HandlerResult<T = unknown> {
  status: number;
  body: T | { code: string; message: string };
}

/** API errors keep their status and message. Anything else is a 502 with no internals. */
export function toErrorResult(e: unknown): HandlerResult {
  if (e instanceof ApiError) {
    const status = e.status >= 400 && e.status < 500 ? e.status : 502;
    return { status, body: { code: e.code, message: e.message } };
  }
  console.error(e);
  return {
    status: 502,
    body: { code: 'upstream_error', message: 'The store API did not answer. Is it running?' },
  };
}
