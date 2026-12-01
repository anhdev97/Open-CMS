import { createClient } from './client.js';
import type { Client } from './types.js';

let factory: () => Client = () => createClient();
let cached: Client | undefined;

/** Replaces how entries without a bound client get theirs (the server and browser builds each set their own). */
export function setDefaultClientFactory(fn: () => Client): void {
  factory = fn;
  cached = undefined;
}

export function defaultClient(): Client {
  return (cached ??= factory());
}
