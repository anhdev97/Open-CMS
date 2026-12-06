// Shared bits of the account pages: Tailwind classes, the order shape, money formatting and error texts. API calls
// go through @opencloudcms/client (useClient / useCustomer / useSignIn): same-origin, the httpOnly `oc_customer`
// cookie rides along by itself and no token ever reaches this code.
import { errorMessage, utils, type ErrorMessages, type Money } from '@opencloudcms/client';

/** Language of the account pages' texts (dates, money, error messages). */
export const LOCALE = 'en-US';

export interface OrderView {
  code: string;
  orderStatus: string;
  items: { productId: string; sku: string | null; name: string | null; quantity: number; price: Money }[] | null;
  total: Money | null;
  createdAt: string;
}

/** Codes of this store's own routes (/api/store/orders) and of the BFF sign-in (`?error=`), on top of the SDK's. */
const STORE_MESSAGES: ErrorMessages = {
  product_unavailable: { 'en-US': 'One of the products is no longer available.' },
  mixed_currency: { 'en-US': 'Products in different currencies cannot be ordered together.' },
  login_failed: { 'en-US': 'Sign-in failed. Please try again.' },
  // Verify answers only invalid_code (wrong, expired or used-up code alike): one message covers them all.
  invalid_code: { 'en-US': 'That code is not right, or it has expired. Check it or ask for a new one.' },
};

/** A readable message for an API error (`ApiError`), a sign-in `?error=` code, or anything else thrown. */
export const message = (err: unknown): string => errorMessage(err, LOCALE, STORE_MESSAGES);

export function formatMoney(m: Money | null | undefined): string {
  if (!m) return '';
  try {
    return utils.formatMoney(m, LOCALE);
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
