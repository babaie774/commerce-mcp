export type PostResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** JSON request to this app's own route handlers. Errors come back as a message to show. */
export async function postJson<T = unknown>(
  url: string,
  body: unknown,
  method: 'POST' | 'PATCH' = 'POST',
): Promise<PostResult<T>> {
  try {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (res.ok) return { ok: true, data: data as T };
    const message =
      data && typeof data.message === 'string'
        ? data.message
        : `Request failed (HTTP ${res.status})`;
    return { ok: false, status: res.status, message };
  } catch {
    return { ok: false, status: 0, message: 'Network error. Try again.' };
  }
}
