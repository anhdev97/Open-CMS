import { ApiError } from './errors.js';
import type { ApiIssue, Client, ClientOptions, HttpMethod, RequestOptions, ResolvedClientOptions } from './types.js';

function credentialsFor(baseUrl: string): RequestCredentials {
  if (baseUrl === '') return 'same-origin';
  const here = typeof location !== 'undefined' && location ? location : undefined;
  if (!here) return 'include';
  try {
    return new URL(baseUrl, here.href).origin === here.origin ? 'same-origin' : 'include';
  } catch {
    return 'include';
  }
}

function queryString(query: Record<string, unknown> | undefined, locale: string | undefined): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue;
    qs.append(k, Array.isArray(v) ? v.map(String).join(',') : String(v));
  }
  if (locale && !qs.has('locale')) qs.set('locale', locale);
  const s = qs.toString();
  return s ? `?${s}` : '';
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
    return new ApiError(res.status, code, message, issues, error as Record<string, unknown>);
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

  async function request<T>(method: HttpMethod, path: string, r: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (options.locale) headers['accept-language'] = options.locale;
    Object.assign(headers, lower(options.headers));
    if (options.auth === 'bearer' && options.getAccessToken) {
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
    if (credentials) init.credentials = credentials;
    if (r.signal) init.signal = r.signal;
    if (r.cache) init.cache = r.cache;
    if (r.next) init.next = r.next;

    let res: Response;
    try {
      res = await doFetch(`${options.baseUrl}${path}${queryString(r.query, options.locale)}`, init);
    } catch (e) {
      if (r.signal?.aborted || (e as { name?: unknown })?.name === 'AbortError') throw e;
      throw new ApiError(0, 'network_error', e instanceof Error ? e.message : 'Network error');
    }
    const data = await readBody(res);
    if (!res.ok) throw toApiError(res, data);
    return data as T;
  }

  return { options, request };
}

function lower(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = v;
  return out;
}
