import { createClient } from './client.js';
import { loopbackUrl } from '../next/loopback.js';
import type { Client } from './types.js';

let override: (() => Client) | undefined;
let overridden: Client | undefined;
let server: Client | undefined;
let browser: Client | undefined;

/** Overrides the default content client (tests / apps). Pass `undefined` to go back to the environment rule. */
export function setDefaultClientFactory(fn: (() => Client) | undefined): void {
  override = fn;
  overridden = undefined;
}

/**
 * The client used by content entries without a bound client, chosen per call by environment (not by which entry
 * loaded last): no `window` → the process-cached `publicClient()` (loopback, cacheable); otherwise a same-origin
 * cookie client. No `next/*` is imported here; the server client is `publicClient()` minus the Next-only options.
 */
export function defaultClient(): Client {
  if (override) return (overridden ??= override());
  if (typeof window === 'undefined') return (server ??= createClient({ baseUrl: loopbackUrl(), auth: 'cookie' }));
  return (browser ??= createClient());
}
