/**
 * Loopback base URL of the OpenCloudCMS API for server-side calls: `OPENCLOUDCMS_INTERNAL_URL` when set, else
 * `http://127.0.0.1:${PORT ?? 4000}` (the default `PORT` of `core/blocks`' `resolveBaseUrl`). Read per call, so a
 * `PORT` set after import counts. Trailing slashes removed.
 */
export function loopbackUrl(): string {
  const env: Record<string, string | undefined> = typeof process !== 'undefined' && process?.env ? process.env : {};
  const url = env.OPENCLOUDCMS_INTERNAL_URL || `http://127.0.0.1:${env.PORT || 4000}`;
  return url.replace(/\/+$/, '');
}
