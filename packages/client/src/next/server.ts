// Next.js server helpers (react-server build only). `next/headers` / `next/navigation` are imported lazily inside
// the functions, never at module load, so this file can be loaded anywhere without Next.
import { createClient } from '../core/client.js';
import { setDefaultClientFactory } from '../core/default-client.js';
import type { Client, ClientOptions } from '../core/types.js';
import type { Customer } from '../core/auth.js';
import { safeReturnTo } from '../core/utils.js';
import { loopbackUrl } from './loopback.js';

export type ServerClientOptions = Omit<ClientOptions, 'baseUrl' | 'auth'>;

const sameOrigin = (url: string, base: string): boolean => {
  try {
    return new URL(url, base).origin === new URL(base).origin;
  } catch {
    return false;
  }
};

async function incomingHeaders(): Promise<Headers> {
  const { headers } = await import('next/headers');
  return (await headers()) as unknown as Headers;
}

/** Loopback client without cookie forwarding: pages that only use it stay static / cacheable (`next` options pass through). */
export function publicClient(o: ServerClientOptions = {}): Client {
  return createClient({ ...o, baseUrl: loopbackUrl(), auth: 'cookie' });
}

/**
 * Loopback client that forwards the incoming request's `cookie` header (read from `next/headers` on every request,
 * only to the loopback origin). Requests default to `cache: 'no-store'`. Using it makes the page dynamic.
 */
export function serverClient(o: ServerClientOptions = {}): Client {
  const baseUrl = loopbackUrl();
  const inner: typeof fetch = o.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const forwarding = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!sameOrigin(url, baseUrl)) return inner(input, init);
    const cookie = (await incomingHeaders()).get('cookie');
    const headers = new Headers(init?.headers);
    if (cookie && !headers.has('cookie')) headers.set('cookie', cookie);
    return inner(input, { ...init, headers, cache: init?.cache ?? 'no-store' });
  }) as typeof fetch;
  return createClient({ ...o, baseUrl, auth: 'cookie', fetch: forwarding });
}

/** The signed-in customer of the current request, `null` when signed out. Never cached across requests. */
export function getCustomer(): Promise<Customer | null> {
  return serverClient().auth.me();
}

/**
 * The signed-in customer, or a `redirect()` to the sign-in route. `returnTo` defaults to the request path from the
 * `x-pathname` header (set it in middleware), then Next's `next-url`, else `/`; always passed through `safeReturnTo`.
 */
export async function requireCustomer(o: { returnTo?: string } = {}): Promise<Customer> {
  const customer = await getCustomer();
  if (customer) return customer;
  let returnTo = o.returnTo;
  if (returnTo === undefined) {
    const h = await incomingHeaders();
    returnTo = h.get('x-pathname') ?? h.get('next-url') ?? '/';
  }
  const { redirect } = await import('next/navigation');
  return redirect(`/api/customer/auth/login?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`);
}

/** Server build: entries without a bound client (`createContentApi()`) use `publicClient()`. */
export function configureServerDefault(): void {
  setDefaultClientFactory(() => publicClient());
}
