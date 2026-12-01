/**
 * Loopback base URL of the OpenCloudCMS API for server-side calls: `http://127.0.0.1:${PORT ?? 4000}`, the same rule
 * as `core/blocks`' `resolveBaseUrl` (there is no `OPENCLOUDCMS_INTERNAL_URL`; it was removed). Read per call, so a
 * `PORT` set after import counts.
 */
export function loopbackUrl(): string {
  const env: Record<string, string | undefined> = typeof process !== 'undefined' && process?.env ? process.env : {};
  return `http://127.0.0.1:${env.PORT ?? 4000}`;
}
