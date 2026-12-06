// Hook-free logic of the header account menu (tested in test/header-account.test.ts).
import type { Customer } from '@opencloudcms/client';

/** What the header shows for a signed-in customer: their name, else their phone number, else their email. */
export function accountLabel(customer: Pick<Customer, 'name' | 'identifiers'>): string {
  const name = customer.name?.trim();
  if (name) return name;
  const of = (kind: 'phone' | 'email') => customer.identifiers.find((i) => i.kind === kind)?.value;
  return of('phone') ?? of('email') ?? '';
}
