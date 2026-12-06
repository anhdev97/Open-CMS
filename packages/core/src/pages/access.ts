import type { Request, Response } from 'express';
import type { CustomerAuthenticator } from '@opencloudcms/oauth2';

const CUSTOMER_COOKIE_RE = /(?:^|;)\s*oc_customer=/;

/**
 * Page Access on the public API (page-actions goal 10). A `customer` page is served whole only to a request with a
 * valid customer session (`oc_customer` cookie or a customer bearer token; an admin session never counts). Answers
 * about such a page are per visitor: `Cache-Control: no-store`, `Vary: Cookie, Authorization`. Public pages are
 * untouched (no customer lookup, headers as before).
 */
export const isCustomerPage = (entry: unknown): boolean =>
  !!entry && typeof entry === 'object' && (entry as Record<string, unknown>).access === 'customer';

/** Keys of a `customer` page that lists and anonymous by-id reads show: never its title, content, SEO or layout. */
const LISTED_KEYS = new Set(['documentId', 'locale', 'status', 'path', 'kind', 'access', 'createdAt', 'updatedAt', 'publishedAt']);

/** A `customer` page without its content (lists, anonymous by-id); other entries unchanged. */
export function withoutGatedContent<T>(entry: T): T {
  if (!isCustomerPage(entry)) return entry;
  return Object.fromEntries(Object.entries(entry as Record<string, unknown>).filter(([k]) => LISTED_KEYS.has(k))) as T;
}

/**
 * Filter / sort keys of a page list that do not belong to {@link LISTED_KEYS} (e.g. `title`, `content`): without a
 * customer session they would let anyone probe the hidden title of a `customer` page, so such lists are refused.
 */
export function unlistedQueryKeys(params: { filter?: Record<string, string>; sort?: unknown }): string[] {
  const keys = Object.keys(params.filter ?? {}).map((k) => k.replace(/\[in\]$/, ''));
  if (params.sort !== undefined) {
    const sorts = Array.isArray(params.sort) ? params.sort : [params.sort];
    for (const s of sorts) keys.push(String(s).split(':')[0]);
  }
  return [...new Set(keys.filter((k) => !LISTED_KEYS.has(k)))];
}

/** `Cache-Control: no-store` and `Vary` gains `Cookie, Authorization` (appended: the CORS `Origin` stays). */
export function perVisitor(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.vary('Cookie');
  res.vary('Authorization');
}

/**
 * Whether the request carries a valid customer session. Without an `oc_customer` cookie or an `Authorization`
 * header there is no lookup (and so no cookie-clearing `Set-Cookie` on anonymous answers). An unusable credential is
 * "no customer", never a 401 challenge: the `WWW-Authenticate` header a bad bearer token sets is removed.
 */
export async function hasCustomer(customers: CustomerAuthenticator, req: Request, res: Response): Promise<boolean> {
  const cookie = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  if (!CUSTOMER_COOKIE_RE.test(cookie) && !req.headers.authorization) return false;
  const found = await customers.tryAuthenticate(req, res);
  if (!found) res.removeHeader('WWW-Authenticate');
  return !!found;
}
