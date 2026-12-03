import { ApiError } from './errors.js';
import { createAssets, createContent } from './content.js';
import { createAuth } from './auth.js';
import { createAccount } from './account.js';
import { createActions } from './actions.js';
import type { ApiIssue, Client, ClientOptions, HttpMethod, RequestOptions, ResolvedClientOptions } from './types.js';

/**
 * Cookie mode: `same-origin` when `baseUrl` is the page origin (or empty). Another origin (or one that cannot be
 * determined) gets `omit`: the SDK never sends cookies cross-origin; cross-origin storefronts use bearer mode.
 */
function credentialsFor(baseUrl: string): RequestCredentials {
  if (baseUrl === '') return 'same-origin';
  const here = typeof location !== 'undefined' && location ? location : undefined;
  if (!here) return 'omit';
  try {
    return new URL(baseUrl, here.href).origin === here.origin ? 'same-origin' : 'omit';
  } catch {
    return 'omit';
  }
}

/** `https://x`, `mailto:x` or `//host/x`: used as given, never prefixed with the base URL. */
const isAbsolute = (path: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//');

function queryValue(key: string, v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && v !== null) throw new TypeError(`query value for ${key} must be a scalar or array`);
  return String(v);
}

/** `path` (leading `/` ensured) with its own query merged with `query`; `locale` added on GET unless set (or `null`). */
function buildPath(path: string, query: Record<string, unknown> | undefined, locale: string | undefined): string {
  const p = isAbsolute(path) || path.startsWith('/') ? path : `/${path}`;
  const at = p.indexOf('?');
  const pathname = at < 0 ? p : p.slice(0, at);
  const qs = new URLSearchParams(at < 0 ? '' : p.slice(at + 1));
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue;
    qs.append(k, Array.isArray(v) ? v.map((x) => queryValue(k, x)).join(',') : queryValue(k, v));
  }
  const suppressed = query !== undefined && Object.prototype.hasOwnProperty.call(query, 'locale') && query.locale === null;
  if (locale && !suppressed && !qs.has('locale')) qs.set('locale', locale);
  // Keep `[ ] ,` readable (`filter[a][in]=x,y`); all are legal in a query string.
  const s = qs.toString().replace(/%5B/gi, '[').replace(/%5D/gi, ']').replace(/%2C/gi, ',');
  return s ? `${pathname}?${s}` : pathname;
}

async function readBody(res: Response): Promise<unknown> {
  if (res.status === 204) return undefined;
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toApiError(res: Response, body: unknown): ApiError {
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  if (typeof error === 'object' && error !== null) {
    const e = error as { code?: unknown; message?: unknown; issues?: unknown };
    const code = typeof e.code === 'string' && e.code ? e.code : `http_${res.status}`;
    const message = typeof e.message === 'string' ? e.message : `${res.status} ${res.statusText}`.trim();
    const issues = Array.isArray(e.issues) ? (e.issues as ApiIssue[]) : undefined;
    // A 401 from the actions endpoint carries the server's sign-in path next to `error`: expose it as `details.signIn`.
    const signIn = (body as { signIn?: unknown }).signIn;
    const details = typeof signIn === 'string' && !('signIn' in error) ? { ...(error as Record<string, unknown>), signIn } : error;
    return new ApiError(res.status, code, message, issues, details as Record<string, unknown>);
  }
  return new ApiError(res.status, `http_${res.status}`, `${res.status} ${res.statusText}`.trim());
}

export function createClient(o: ClientOptions = {}): Client {
  const options: ResolvedClientOptions = Object.freeze({
    ...o,
    baseUrl: (o.baseUrl ?? '').replace(/\/+$/, ''),
    auth: o.auth ?? 'cookie',
  });
  const doFetch: typeof fetch = o.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const credentials = options.auth === 'cookie' ? credentialsFor(options.baseUrl) : undefined;

  /**
   * Credentials and bearer tokens go only to the client's own origin. The final URL is always resolved the way a
   * browser would (so `/\\evil.com` or `/\t/evil.com` count as another host) and its origin compared; fails closed.
   */
  function toBaseOrigin(url: string): boolean {
    try {
      const here = typeof location !== 'undefined' && location ? location.href : 'http://invalid.invalid/';
      const base = new URL(options.baseUrl || '/', here);
      return new URL(url, base).origin === base.origin;
    } catch {
      return false;
    }
  }

  async function request<T>(method: HttpMethod, path: string, r: RequestOptions = {}): Promise<T> {
    const abs = isAbsolute(path);
    const url = `${abs ? '' : options.baseUrl}${buildPath(path, r.query, method === 'GET' && !abs ? options.locale : undefined)}`;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (options.locale) headers['accept-language'] = options.locale;
    Object.assign(headers, lower(options.headers));
    const own = toBaseOrigin(url);
    if (own && options.auth === 'bearer' && options.getAccessToken) {
      const token = await options.getAccessToken();
      if (token) headers.authorization = `Bearer ${token}`;
    }
    Object.assign(headers, lower(r.headers));
    let body: string | undefined;
    if (r.body !== undefined) {
      body = JSON.stringify(r.body);
      headers['content-type'] ??= 'application/json';
    }
    const init: RequestInit & { next?: RequestOptions['next'] } = { method, headers };
    if (body !== undefined) init.body = body;
    if (credentials && own) init.credentials = credentials;
    if (r.signal) init.signal = r.signal;
    if (r.cache) init.cache = r.cache;
    if (r.next) init.next = r.next;

    let res: Response;
    let data: unknown;
    try {
      res = await doFetch(url, init);
      data = await readBody(res);
    } catch (e) {
      if (r.signal?.aborted || (e as { name?: unknown })?.name === 'AbortError') throw e;
      throw new ApiError(0, 'network_error', e instanceof Error ? e.message : 'Network error');
    }
    if (!res.ok) throw toApiError(res, data);
    return data as T;
  }

  const client = { options, request } as Client;
  (client as { content: Client['content'] }).content = createContent(client);
  (client as { assets: Client['assets'] }).assets = createAssets(client);
  (client as { auth: Client['auth'] }).auth = createAuth(client);
  (client as { account: Client['account'] }).account = createAccount(client);
  (client as { actions: Client['actions'] }).actions = createActions(client);
  return client;
}

function lower(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = v;
  return out;
}
