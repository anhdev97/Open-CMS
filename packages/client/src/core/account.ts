import type { Customer } from './auth.js';
import type { Client } from './types.js';

export interface AccountClient {
  update(o: { name: string | null }): Promise<Customer>;
  password: {
    /** For an account without a password yet. */
    set(newPassword: string): Promise<void>;
    change(currentPassword: string, newPassword: string): Promise<void>;
  };
  identifiers: {
    add(identifier: string): Promise<{ resendAfterSec: number }>;
    verify(identifier: string, code: string): Promise<Customer>;
    remove(id: string): Promise<Customer>;
  };
}

const BASE = '/api/customer/account';

export function createAccount(client: Client): AccountClient {
  return {
    update: (o) => client.request<Customer>('PATCH', BASE, { body: { name: o.name } }),
    password: {
      async set(newPassword) {
        await client.request('POST', `${BASE}/password`, { body: { newPassword } });
      },
      async change(currentPassword, newPassword) {
        await client.request('POST', `${BASE}/password`, { body: { currentPassword, newPassword } });
      },
    },
    identifiers: {
      add: (identifier) => client.request('POST', `${BASE}/identifiers`, { body: { identifier } }),
      verify: (identifier, code) => client.request<Customer>('POST', `${BASE}/identifiers/verify`, { body: { identifier, code } }),
      remove: (id) => client.request<Customer>('DELETE', `${BASE}/identifiers/${encodeURIComponent(id)}`),
    },
  };
}
