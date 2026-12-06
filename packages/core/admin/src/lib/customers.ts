// Thin wrappers over `/api/admin/customers*` plus the pure helpers of the Customers page. Relative imports only (ruling R4).
import { api } from './api';

export interface AdminCustomerIdentifier {
  id: string;
  kind: 'phone' | 'email';
  value: string;
  verified: boolean;
}

export interface AdminCustomer {
  id: string;
  name: string | null;
  status: 'active' | 'disabled';
  hasPassword: boolean;
  identifiers: AdminCustomerIdentifier[];
}

export interface CustomersPage {
  data: AdminCustomer[];
  meta: { total: number; limit: number; offset: number };
}

export const PAGE_SIZE = 50;

const base = '/api/admin/customers';

export function listCustomers(p: { q?: string; limit: number; offset: number }): Promise<CustomersPage> {
  const qs = new URLSearchParams();
  if (p.q) qs.set('q', p.q);
  qs.set('limit', String(p.limit));
  qs.set('offset', String(p.offset));
  return api<CustomersPage>(`${base}?${qs}`);
}

export const getCustomer = (id: string) => api<AdminCustomer>(`${base}/${encodeURIComponent(id)}`);

export const updateCustomer = (id: string, patch: { name?: string | null; status?: 'active' | 'disabled' }) =>
  api<AdminCustomer>(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch });

/** Which actions apply: editing needs `customers.manage`; disable only when active, enable only when disabled. */
export function customerActions(
  c: Pick<AdminCustomer, 'status'>,
  permissions: readonly string[],
): { canEdit: boolean; canDisable: boolean; canEnable: boolean } {
  const manage = permissions.includes('customers.manage');
  return { canEdit: manage, canDisable: manage && c.status === 'active', canEnable: manage && c.status === 'disabled' };
}

/** Phone first, then email; stable otherwise. */
export function sortIdentifiers(ids: AdminCustomer['identifiers']): AdminCustomer['identifiers'] {
  const rank = (i: { kind: string }) => (i.kind === 'phone' ? 0 : 1);
  return ids.map((v, n) => ({ v, n })).sort((a, b) => rank(a.v) - rank(b.v) || a.n - b.n).map((x) => x.v);
}

/** `?q=&page=&id=` of the Customers page: `q` trimmed, `page` an integer ≥ 1. */
export function parseCustomersQuery(search: URLSearchParams): { q: string; page: number; id: string | null } {
  const page = Number.parseInt(search.get('page') ?? '', 10);
  return { q: (search.get('q') ?? '').trim(), page: Number.isFinite(page) && page >= 1 ? page : 1, id: search.get('id') || null };
}

/** Admin-relative URL of the Customers page; defaults (`page` 1, empty `q`, no `id`) are omitted. */
export function customersHref(s: { q?: string; page?: number; id?: string | null }): string {
  const qs = new URLSearchParams();
  if (s.q) qs.set('q', s.q);
  if (s.page && s.page > 1) qs.set('page', String(s.page));
  if (s.id) qs.set('id', s.id);
  const str = qs.toString();
  return str ? `/customers?${str}` : '/customers';
}

/** Number of the last page for `total` customers (1 when there are none). */
export const lastPage = (total: number): number => Math.max(1, Math.ceil(total / PAGE_SIZE));
