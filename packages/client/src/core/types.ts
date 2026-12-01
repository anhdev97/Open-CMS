export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export type MessageLocale = 'en-US' | 'vi-VN';

/** Error texts by code, then by locale. Overrides and extends the built-in messages. */
export type ErrorMessages = Partial<Record<string, Partial<Record<MessageLocale, string>>>>;

export interface ClientOptions {
  /** API origin (and optional path prefix). Default `''`: same origin as the page. */
  baseUrl?: string;
  /** `cookie` (default): the session cookie, tokens never exposed. `bearer`: `Authorization: Bearer <getAccessToken()>`. */
  auth?: 'cookie' | 'bearer';
  /** Bearer mode only. A `null` token sends no `Authorization` header. */
  getAccessToken?: () => string | null | Promise<string | null>;
  /** Sent as the `locale` query and `Accept-Language`. */
  locale?: string;
  /** Injectable fetch (tests, React Native). Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** Extra headers on every request (e.g. server-side cookie forwarding). */
  headers?: Record<string, string>;
  messages?: ErrorMessages;
}

export type ResolvedClientOptions = Readonly<Omit<ClientOptions, 'baseUrl' | 'auth'> & { baseUrl: string; auth: 'cookie' | 'bearer' }>;

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  cache?: RequestCache;
  /** Next.js fetch cache options (ignored outside Next). */
  next?: { revalidate?: number | false; tags?: string[] };
}

export interface Client {
  readonly options: ResolvedClientOptions;
  request<T = unknown>(method: HttpMethod, path: string, o?: RequestOptions): Promise<T>;
}

export interface ApiIssue {
  path: (string | number)[];
  message: string;
}
