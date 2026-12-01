// Browser helpers of the account pages (client components only). Every call is same-origin: the `oc_customer`
// cookie is httpOnly and rides along by itself; no token ever reaches this code.

export interface ApiAnswer<T = any> {
  status: number;
  body: T;
}

export interface Money {
  amount: number;
  currency: string;
}

export interface OrderView {
  code: string;
  orderStatus: string;
  items: { productId: string; sku: string | null; name: string | null; quantity: number; price: Money }[] | null;
  total: Money | null;
  createdAt: string;
}

export interface Me {
  id: string;
  name: string | null;
  identifiers: { kind: 'email' | 'phone'; value: string; verified: boolean }[];
}

/** Sign-in methods the admin turned on (`GET /api/customer/auth/methods`); `null` = that kind is off. */
export interface Methods {
  email: { otp: boolean; password: boolean } | null;
  phone: { otp: boolean; password: boolean } | null;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<ApiAnswer<T>> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = undefined;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  return { status: res.status, body: parsed as T };
}

export const getJson = <T = any>(url: string) => call<T>('GET', url);
export const postJson = <T = any>(url: string, body?: unknown) => call<T>('POST', url, body ?? {});
export const patchJson = <T = any>(url: string, body: unknown) => call<T>('PATCH', url, body);

/** Starts the site's sign-in (the BFF), coming back to `returnTo` afterwards. */
export function signIn(returnTo = '/account'): void {
  window.location.assign(`/api/customer/auth/login?${new URLSearchParams({ returnTo })}`);
}

const MESSAGES: Record<string, string> = {
  invalid_identifier: 'Enter a valid phone number or email address.',
  identifier_kind_disabled: 'Signing in with this kind of identifier is turned off.',
  method_disabled: 'This sign-in method is turned off for this kind of identifier.',
  // Verify answers only invalid_code (wrong, expired or used-up code alike): one message covers them all.
  invalid_code: 'That code is not right, or it has expired. Check it or ask for a new one.',
  invalid_credentials: 'Wrong phone number / email or password.',
  account_disabled: 'This account is disabled.',
  rate_limited: 'Too many attempts. Wait a moment and try again.',
  weak_password: 'Choose a longer password (it must not be your phone number or email).',
  validation_failed: 'Check the form and try again.',
  product_unavailable: 'One of the products is no longer available.',
  mixed_currency: 'Products in different currencies cannot be ordered together.',
  login_failed: 'Sign-in failed. Please try again.',
  invalid_state: 'Your sign-in took too long. Please start again.',
  login_expired: 'Your sign-in took too long. Please start again.',
  unauthenticated: 'Please sign in again.',
};

/** A readable message for an `{ error: { code, message } }` answer (or a sign-in `?error=` code). */
export function errorMessage(answer: ApiAnswer | string): string {
  const code = typeof answer === 'string' ? answer : answer.body?.error?.code;
  if (typeof code === 'string' && MESSAGES[code]) return MESSAGES[code];
  if (typeof answer !== 'string' && typeof answer.body?.error?.message === 'string') return answer.body.error.message;
  return 'Something went wrong. Please try again.';
}

export function formatMoney(m: Money | null | undefined): string {
  if (!m) return '';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: m.currency }).format(m.amount);
  } catch {
    return `${m.amount} ${m.currency}`;
  }
}

/** Shared Tailwind classes, in the colors of src/theme.ts. */
export const ui = {
  page: 'mx-auto w-full max-w-xl px-6 py-16',
  card: 'rounded-lg border border-(--ocms-color-line) bg-(--ocms-color-surface) p-6',
  label: 'block text-sm font-medium',
  input:
    'mt-1 block w-full rounded-md border border-(--ocms-color-line) bg-white px-3 py-2 text-(--ocms-color-ink) focus:outline-2 focus:outline-(--ocms-color-accent)',
  button:
    'inline-flex items-center justify-center rounded-md bg-(--ocms-color-accent) px-4 py-2 font-medium text-(--ocms-color-accent-ink) disabled:opacity-50',
  link: 'underline underline-offset-2',
  error: 'rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800',
  muted: 'text-sm opacity-70',
};
