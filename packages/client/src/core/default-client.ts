import { createClient } from './client.js';
import { publicClient } from '../next/server.js';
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
 * cookie client. `next/*` is only imported lazily inside next/server.ts functions, so this stays browser-safe.
 */
export function defaultClient(): Client {
  if (override) return (overridden ??= override());
  if (typeof window === 'undefined') return (server ??= publicClient());
  return (browser ??= createClient());
}
