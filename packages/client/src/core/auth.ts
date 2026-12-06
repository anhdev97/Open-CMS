import { ApiError, isApiError } from './errors.js';
import type { Client } from './types.js';
import { safeReturnTo } from './utils.js';

export interface Customer {
  id: string;
  name: string | null;
  identifiers: { id: string; kind: 'email' | 'phone'; value: string; verified: boolean }[];
}

type MethodFlags = { otp: boolean; password: boolean };
export interface SignInMethods {
  email: MethodFlags | null;
  phone: MethodFlags | null;
}

export interface AuthClient {
  /** The signed-in customer; `null` when not signed in (401). */
  me(): Promise<Customer | null>;
  methods(): Promise<SignInMethods>;
  /** Cookie mode: navigates to the BFF login. Bearer mode: throws `unsupported_in_bearer_mode`. */
  signIn(returnTo?: string): void;
  signOut(o?: { navigate?: boolean }): Promise<{ redirectTo: string }>;
  otp: {
    /** `{ redirectTo }` when the interaction has already ended (follow it with `followRedirect`). */
    request(uid: string, identifier: string): Promise<{ resendAfterSec: number } | { redirectTo: string }>;
    verify(uid: string, identifier: string, code: string, name?: string): Promise<{ redirectTo: string }>;
  };
  password: { signIn(uid: string, identifier: string, password: string): Promise<{ redirectTo: string }> };
  passwordReset: {
    request(identifier: string): Promise<{ resendAfterSec: number }>;
    confirm(identifier: string, code: string, newPassword: string): Promise<void>;
  };
  /** Navigates to `redirectTo` when it is a path or on this origin; otherwise `/`. */
  followRedirect(r: { redirectTo: string }): void;
}

const enc = encodeURIComponent;

/** A same-site navigation target: a safe local path, or an absolute http(s) URL on this origin; else `/`. */
export function safeRedirectTarget(redirectTo: string): string {
  if (typeof redirectTo === 'string' && redirectTo.startsWith('/')) return safeReturnTo(redirectTo);
  const here = typeof location !== 'undefined' && location ? location : undefined;
  if (!here || typeof redirectTo !== 'string') return '/';
  try {
    const u = new URL(redirectTo);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === here.origin) return redirectTo;
  } catch {
    /* not absolute */
  }
  return '/';
}

function navigate(to: string): void {
  if (typeof location === 'undefined' || !location) return;
  location.assign(to);
}

export function createAuth(client: Client): AuthClient {
  const post = <T>(path: string, body?: unknown) => client.request<T>('POST', path, body === undefined ? {} : { body });
  const auth: AuthClient = {
    async me() {
      try {
        return await client.request<Customer>('GET', '/api/customer/auth/me');
      } catch (e) {
        if (isApiError(e) && e.status === 401) return null;
        throw e;
      }
    },
    methods: () => client.request<SignInMethods>('GET', '/api/customer/auth/methods'),
    signIn(returnTo) {
      if (client.options.auth === 'bearer') {
        throw new ApiError(0, 'unsupported_in_bearer_mode', 'signIn() is not available in bearer mode; sign in with your own OAuth flow');
      }
      const current = typeof location !== 'undefined' && location ? `${location.pathname}${location.search ?? ''}` : '/';
      navigate(`/api/customer/auth/login?returnTo=${enc(safeReturnTo(returnTo ?? current))}`);
    },
    async signOut(o) {
      const out = await post<{ redirectTo: string }>('/api/customer/auth/logout');
      if (o?.navigate !== false) auth.followRedirect(out);
      return out;
    },
    otp: {
      request: (uid, identifier) => post(`/oauth2/interaction/${enc(uid)}/customer/otp`, { identifier }),
      verify: (uid, identifier, code, name) =>
        post(`/oauth2/interaction/${enc(uid)}/customer/otp/verify`, name === undefined ? { identifier, code } : { identifier, code, name }),
    },
    password: {
      signIn: (uid, identifier, password) => post(`/oauth2/interaction/${enc(uid)}/customer/password`, { identifier, password }),
    },
    passwordReset: {
      request: (identifier) => post('/api/customer/auth/password-reset', { identifier }),
      async confirm(identifier, code, newPassword) {
        await post('/api/customer/auth/password-reset/confirm', { identifier, code, newPassword });
      },
    },
    followRedirect: (r) => navigate(safeRedirectTarget(r?.redirectTo)),
  };
  return auth;
}
