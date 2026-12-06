import { ApiError, createClient, isApiError, type Client } from '@opencloudcms/client';
import type { Locale } from '@opencloudcms/schema';
import type { AssetRef, ContentFetcher, Entry } from './resolve';
import type { DetailPaths } from './types';

const MAX_IDS = 100;
const PAGE_API_ID = 'opencloudcmsPage';

/** A failed API call of a fetcher or of `createCmsPage`: the SDK's `ApiError` (`status`, `code`, API message). */
export class FetchError extends ApiError {
  constructor(message: string, status: number, from?: Pick<ApiError, 'code' | 'issues' | 'details'>) {
    super(status, from?.code ?? `http_${status}`, message, from?.issues, from?.details);
    this.name = 'FetchError';
  }
}

/** SDK errors as `FetchError` (same status, code, message and issues); anything else unchanged. */
export function toFetchError(e: unknown): unknown {
  return isApiError(e) && !(e instanceof FetchError) ? new FetchError(e.message, e.status, e) : e;
}

/**
 * SDK client for core's own calls. `auth: 'bearer'` without a token: no `Authorization` header and no `credentials`
 * (the SDK's cookie mode would set them); the session goes only where asked: the forwarded `cookie` header (server)
 * or `credentials: 'include'` (browser).
 */
export function apiClient(baseUrl: string, o: { cookie?: string; include?: boolean } = {}): Client {
  return createClient({
    baseUrl,
    auth: 'bearer',
    ...(o.cookie ? { headers: { cookie: o.cookie } } : {}),
    ...(o.include ? { fetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, { ...init, credentials: 'include' }) } : {}),
  });
}

type Mode = {
  prefix: string;
  draft: boolean;
  cookie?: string;
  credentials: boolean;
  assetsPath: string;
  /** Admin type list, read to know the private types (only where private entries are readable). */
  typesPath?: string;
};

function createFetcher(baseUrl: string, mode: Mode): ContentFetcher {
  const client = apiClient(baseUrl, { cookie: mode.cookie, include: mode.credentials });
  // Detail paths are public for both modes: never sent the session.
  const anonymous = mode.cookie || mode.credentials ? apiClient(baseUrl) : client;

  async function list(apiId: string, params: [string, string][]): Promise<Entry[]> {
    const query: Record<string, string> = mode.draft ? { status: 'draft' } : {};
    for (const [k, v] of params) query[k] = v;
    return get<Entry>(`${mode.prefix}/${encodeURIComponent(apiId)}`, query);
  }

  async function read<T>(c: Client, path: string, query?: Record<string, string>): Promise<T> {
    try {
      // Drafts are per session: never cached by the browser or by Next's fetch cache.
      return await c.request<T>('GET', path, { query, ...(mode.draft ? { cache: 'no-store' as const } : {}) });
    } catch (e) {
      throw toFetchError(e);
    }
  }

  async function get<T>(path: string, query?: Record<string, string>): Promise<T[]> {
    const body = await read<{ data?: T[] } | undefined>(client, path, query);
    return Array.isArray(body?.data) ? body.data : [];
  }

  async function assets(ids: string[]): Promise<AssetRef[]> {
    const unique = [...new Set(ids)];
    const out: AssetRef[] = [];
    for (let i = 0; i < unique.length; i += MAX_IDS) {
      const rows = await get<Record<string, unknown>>(mode.assetsPath, { ids: unique.slice(i, i + MAX_IDS).join(',') });
      for (const a of rows) {
        if (typeof a.id !== 'string' || typeof a.url !== 'string') continue;
        out.push({
          id: a.id,
          url: a.url,
          ...(typeof a.alt === 'string' ? { alt: a.alt } : {}),
          ...(typeof a.width === 'number' ? { width: a.width } : {}),
          ...(typeof a.height === 'number' ? { height: a.height } : {}),
        });
      }
    }
    return out;
  }

  async function byIds(apiId: string, ids: string[], locale: Locale): Promise<Entry[]> {
    const unique = [...new Set(ids)];
    const out: Entry[] = [];
    for (let i = 0; i < unique.length; i += MAX_IDS) {
      const chunk = unique.slice(i, i + MAX_IDS);
      out.push(
        ...(await list(apiId, [
          ['filter[documentId][in]', chunk.join(',')],
          ['locale', locale],
          ['limit', String(MAX_IDS)],
        ])),
      );
    }
    return out;
  }

  let privateIds: Promise<ReadonlySet<string>> | null = null;
  const typesPath = mode.typesPath;
  const privateApiIds = typesPath
    ? () =>
        (privateIds ??= get<{ apiId?: unknown; private?: unknown }>(typesPath).then(
          (types) => new Set(types.filter((t) => t.private === true && typeof t.apiId === 'string').map((t) => t.apiId as string)),
          (e) => {
            privateIds = null;
            throw e;
          },
        ))
    : undefined;

  async function detailPaths(): Promise<DetailPaths> {
    // Public endpoint for both modes: only usable detail pages of non-private types (no drafts involved).
    const body = await read<{ data?: unknown } | undefined>(anonymous, `/api/content/${PAGE_API_ID}/detail-paths`);
    const out: DetailPaths = {};
    if (body?.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
      for (const [apiId, d] of Object.entries(body.data as Record<string, unknown>)) {
        const v = d as { path?: unknown; slugField?: unknown } | null;
        if (v && typeof v.path === 'string') out[apiId] = { path: v.path, ...(typeof v.slugField === 'string' ? { slugField: v.slugField } : {}) };
      }
    }
    return out;
  }

  return {
    byIds,
    assets,
    detailPaths,
    ...(privateApiIds ? { privateApiIds } : {}),
    query(apiId, q, locale) {
      const params: [string, string][] = [['locale', locale], ['limit', String(q.limit)]];
      if (q.sort) params.push(['sort', q.sort]);
      for (const [k, v] of Object.entries(q.filter ?? {})) params.push([`filter[${k}]`, v]);
      return list(apiId, params);
    },
    async pagePaths(ids, locale, defaultLocale) {
      const result: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]));
      const apply = (rows: Entry[]) => {
        for (const e of rows) if (e.documentId in result && result[e.documentId] === null && typeof e.path === 'string') result[e.documentId] = e.path;
      };
      apply(await byIds(PAGE_API_ID, ids, locale));
      const missing = ids.filter((id) => result[id] === null);
      if (missing.length && defaultLocale !== locale) apply(await byIds(PAGE_API_ID, missing, defaultLocale));
      return result;
    },
  };
}

/** Published content over `/api/content/**` (no auth). */
export function publicFetcher(baseUrl: string): ContentFetcher {
  return createFetcher(baseUrl, { prefix: '/api/content', draft: false, credentials: false, assetsPath: '/api/content/assets' });
}

/**
 * Draft content over `/api/admin/content/**` (`status=draft`). In the browser the session cookie is sent with
 * `credentials: 'include'`; on the server pass the incoming `cookie` header to forward it.
 */
export function adminFetcher(baseUrl: string, init: { cookie?: string } = {}): ContentFetcher {
  return createFetcher(baseUrl, {
    prefix: '/api/admin/content',
    draft: true,
    cookie: init.cookie,
    credentials: !init.cookie,
    assetsPath: '/api/admin/assets',
    typesPath: '/api/admin/content-types',
  });
}
