// Default (browser) build: the Next server helpers throw when called, so `next/headers` / `next/navigation` never
// enter a browser bundle.
import type { getCustomer as GetCustomer, publicClient as PublicClient, requireCustomer as RequireCustomer, serverClient as ServerClient } from './server.js';

const only = (name: string) => (): never => {
  throw new Error(`${name} is only available in a server component`);
};

export const serverClient: typeof ServerClient = only('serverClient');
export const publicClient: typeof PublicClient = only('publicClient');
export const getCustomer: typeof GetCustomer = only('getCustomer');
export const requireCustomer: typeof RequireCustomer = only('requireCustomer');
