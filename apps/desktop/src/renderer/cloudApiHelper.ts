/**
 * Typed helper for the generic `cloud:api` channel (Floop #4585).
 *
 * Forwards GET/POST/PUT/DELETE requests to the Nekko Cloud API with the
 * device token, restricted to paths starting with /v1/account/, /v1/billing/,
 * /v1/referrals/, /v1/offers/, or the exact path /v1/account.
 *
 * Example:
 *   const profile = await cloudApi<{ displayName: string | null }>('GET', '/v1/account/profile');
 *   await cloudApi('PUT', '/v1/account/profile', { marketing: true });
 */
export async function cloudApi<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  return window.nekko.cloudApi(method, path, body) as Promise<T>;
}
