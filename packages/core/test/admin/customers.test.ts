import { describe, expect, it } from 'vitest';
import {
  customerActions,
  customersHref,
  parseCustomersQuery,
  lastPage,
  sortIdentifiers,
  type AdminCustomer,
} from '../../admin/src/lib/customers';

const customer = (status: AdminCustomer['status']): AdminCustomer => ({
  id: 'c1',
  name: null,
  status,
  hasPassword: false,
  identifiers: [],
});

describe('customerActions', () => {
  it('is read-only without customers.manage', () => {
    expect(customerActions(customer('active'), ['customers.read'])).toEqual({ canEdit: false, canDisable: false, canEnable: false });
  });
  it('offers disable for an active customer', () => {
    expect(customerActions(customer('active'), ['customers.read', 'customers.manage'])).toEqual({ canEdit: true, canDisable: true, canEnable: false });
  });
  it('offers enable for a disabled customer', () => {
    expect(customerActions(customer('disabled'), ['customers.manage'])).toEqual({ canEdit: true, canDisable: false, canEnable: true });
  });
});

describe('parseCustomersQuery', () => {
  it('trims q and clamps page to 1', () => {
    expect(parseCustomersQuery(new URLSearchParams('q=%20lan%20&page=0'))).toEqual({ q: 'lan', page: 1, id: null });
  });
  it('defaults a non-numeric page to 1', () => {
    expect(parseCustomersQuery(new URLSearchParams('page=abc')).page).toBe(1);
  });
  it('reads page and id', () => {
    expect(parseCustomersQuery(new URLSearchParams('page=3&id=x'))).toEqual({ q: '', page: 3, id: 'x' });
  });
});

describe('customersHref', () => {
  it('omits defaults', () => {
    expect(customersHref({})).toBe('/customers');
    expect(customersHref({ q: '', page: 1, id: null })).toBe('/customers');
  });
  it('encodes q and page', () => {
    expect(customersHref({ q: 'a b', page: 2 })).toBe('/customers?q=a+b&page=2');
  });
  it('includes id', () => {
    expect(customersHref({ id: 'x' })).toBe('/customers?id=x');
  });
});

describe('sortIdentifiers', () => {
  it('puts phones before emails, keeping order otherwise', () => {
    const email = { id: '1', kind: 'email' as const, value: 'a@b.c', verified: true };
    const email2 = { id: '3', kind: 'email' as const, value: 'z@b.c', verified: false };
    const phone = { id: '2', kind: 'phone' as const, value: '+84901', verified: false };
    expect(sortIdentifiers([email, email2, phone])).toEqual([phone, email, email2]);
  });
});

describe('lastPage', () => {
  it('is the page count, at least 1', () => {
    expect(lastPage(0)).toBe(1);
    expect(lastPage(50)).toBe(1);
    expect(lastPage(51)).toBe(2);
    expect(lastPage(120)).toBe(3);
  });
  it('is the clamp target for an out-of-range page', () => {
    expect(Math.min(99, lastPage(120))).toBe(3);
  });
});
