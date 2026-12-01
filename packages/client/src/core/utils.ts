import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

export interface Money {
  amount: number;
  currency: string;
}

export type IdentifierKind = 'email' | 'phone';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function formatMoney(m: Money, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency }).format(m.amount);
}

export function formatDate(v: string | Date, locale: string, style: 'date' | 'datetime' = 'date'): string {
  const d = v instanceof Date ? v : new Date(v);
  return new Intl.DateTimeFormat(locale, style === 'datetime' ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }).format(d);
}

/**
 * Source of truth: packages/oauth2/src/customers/identifier.ts and its unit test (packages/oauth2/test/unit/identifier.test.ts);
 * keep this copy in step with them.
 * Same algorithm as the server's `normalizeIdentifier`: email trimmed + lower-cased; phone to E.164 (`region` for local numbers). */
export function normalizeIdentifier(raw: string, region: string): { kind: IdentifierKind; value: string } | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (s.includes('@')) {
    const value = s.toLowerCase();
    return EMAIL_RE.test(value) ? { kind: 'email', value } : null;
  }
  const phone = parsePhoneNumberFromString(s, region as CountryCode);
  if (phone?.isValid()) return { kind: 'phone', value: phone.number };
  // Country code typed without '+' (e.g. 84912345678).
  if (/^\d{8,15}$/.test(s)) {
    const intl = parsePhoneNumberFromString(`+${s}`);
    if (intl?.isValid()) return { kind: 'phone', value: intl.number };
  }
  return null;
}

/** A local absolute path: starts with `/`, no `//`, no `\`, no control characters; anything else `/`. */
export function safeReturnTo(path?: string): string {
  if (typeof path !== 'string' || !path.startsWith('/')) return '/';
  if (path.includes('\\') || path.includes('//')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return '/';
  return path;
}

/** `a=1&b=x+y`; undefined / null skipped, arrays joined with `,`, dates as ISO strings. `[ ] ,` stay readable. */
export function buildQuery(params: Record<string, unknown>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const one = (x: unknown) => (x instanceof Date ? x.toISOString() : String(x));
    qs.append(k, Array.isArray(v) ? v.map(one).join(',') : one(v));
  }
  return qs.toString().replace(/%5B/gi, '[').replace(/%5D/gi, ']').replace(/%2C/gi, ',');
}

/** The public namespace: utilities are exported only through this object. */
export const utils = { formatMoney, formatDate, normalizeIdentifier, safeReturnTo, buildQuery };
