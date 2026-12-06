// Thin wrappers over `/api/admin/customer-auth/settings*`. Relative imports only (ruling R4).
import { t } from '../i18n';
import { api } from './api';
import { ApiError } from './api-error';

export type SignInKind = 'email' | 'phone';

export interface KindMethods {
  enabled: boolean;
  otp: boolean;
  password: boolean;
}

export type SignInMethods = Record<SignInKind, KindMethods>;

export const SIGN_IN_KINDS: SignInKind[] = ['email', 'phone'];

const base = '/api/admin/customer-auth/settings';

export const fetchSignInMethods = () => api<{ methods: SignInMethods }>(base).then((r) => r.methods);

/** How many customers could no longer sign in the way they do today if `methods` were saved. */
export const previewSignInMethods = (methods: SignInMethods) =>
  api<{ affectedCustomers: number }>(`${base}/preview`, { method: 'POST', json: { methods } }).then((r) => r.affectedCustomers);

export const saveSignInMethods = (methods: SignInMethods) =>
  api<{ methods: SignInMethods }>(base, { method: 'PUT', json: { methods } }).then((r) => r.methods);

export const signInMethodsDirty = (a: SignInMethods, b: SignInMethods): boolean =>
  SIGN_IN_KINDS.some((k) => a[k].enabled !== b[k].enabled || a[k].otp !== b[k].otp || a[k].password !== b[k].password);

const KNOWN_ERRORS = ['no_sign_in_method', 'otp_sender_missing', 'forbidden'];

/** Same error with a known code's active-locale message (status, code and issues kept); other errors pass through. */
export function signInError(err: unknown): Error {
  if (err instanceof ApiError && KNOWN_ERRORS.includes(err.code)) {
    return new ApiError(err.status, err.code, t(`customerSignIn.errors.${err.code}`), err.issues, err.retryAfterSec);
  }
  return err instanceof Error ? err : new Error(String(err));
}
