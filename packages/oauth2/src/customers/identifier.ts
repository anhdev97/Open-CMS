import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { normalizeEmail } from '../security/email';

export type IdentifierKind = 'email' | 'phone';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Email -> trimmed + lower-cased; phone -> E.164 using `region` for local numbers. Anything else -> null. */
export function normalizeIdentifier(raw: string, region: string): { kind: IdentifierKind; value: string } | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (s.includes('@')) {
    const value = normalizeEmail(s);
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
