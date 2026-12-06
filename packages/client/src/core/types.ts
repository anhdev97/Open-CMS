import type { AccountClient } from './account.js';
import type { ActionsClient } from './actions.js';
import type { AuthClient } from './auth.js';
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
  readonly content: ContentClient;
  readonly assets: AssetsClient;
  readonly auth: AuthClient;
  readonly account: AccountClient;
  readonly actions: ActionsClient;
}

export type FilterValue = string | number | boolean | { in: (string | number)[] };

export interface ListOptions<F = Record<string, FilterValue>> {
  filter?: F;
  sort?: string;
  limit?: number;
  offset?: number;
  locale?: string;
  fallback?: string;
}

export interface ReadOptions {
  locale?: string;
  fallback?: string;
}

/** `meta` is returned by the API as is. */
export interface ListResult<T> {
  data: T[];
  meta: Record<string, unknown>;
}

export interface ContentClient {
  list<T = Record<string, unknown>>(apiId: string, o?: ListOptions): Promise<ListResult<T>>;
  /** `null` on 404. */
  get<T = Record<string, unknown>>(apiId: string, documentId: string, o?: ReadOptions): Promise<T | null>;
  bySlug<T = Record<string, unknown>>(apiId: string, slug: string, o?: ReadOptions): Promise<T | null>;
  /** Chunks of 100; order of `ids` preserved, missing ids omitted. */
  byIds<T = Record<string, unknown>>(apiId: string, ids: string[], o?: ReadOptions): Promise<T[]>;
}

export interface AssetRef {
  id: string;
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

export interface AssetsClient {
  /** Chunks of 100; unknown ids are omitted. */
  byIds(ids: string[]): Promise<AssetRef[]>;
}

export interface ApiIssue {
  path: (string | number)[];
  message: string;
}
