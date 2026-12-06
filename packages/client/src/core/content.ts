import type { AssetRef, AssetsClient, Client, ContentClient, FilterValue, ListOptions, ListResult, ReadOptions } from './types.js';
import { isApiError } from './errors.js';

const MAX_IDS = 100;

function listQuery(o: ListOptions | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const q: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o?.filter ?? {})) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'object') q[`filter[${k}][in]`] = v.in;
    else q[`filter[${k}]`] = v;
  }
  for (const [k, v] of Object.entries(extra)) q[k] = v;
  if (o?.sort !== undefined) q.sort = o.sort;
  if (o?.limit !== undefined) q.limit = o.limit;
  if (o?.offset !== undefined) q.offset = o.offset;
  if (o?.locale !== undefined) q.locale = o.locale;
  if (o?.fallback !== undefined) q.fallback = o.fallback;
  return q;
}

const apiPath = (apiId: string) => `/api/content/${encodeURIComponent(apiId)}`;

export function createContent(client: Pick<Client, 'request'>): ContentClient {
  async function list<T>(apiId: string, o?: ListOptions): Promise<ListResult<T>> {
    const r = await client.request<{ data?: T[]; meta?: Record<string, unknown> }>('GET', apiPath(apiId), { query: listQuery(o) });
    return { data: r?.data ?? [], meta: r?.meta ?? {} };
  }
  async function get<T>(apiId: string, documentId: string, o?: ReadOptions): Promise<T | null> {
    try {
      const r = await client.request<{ data: T }>('GET', `${apiPath(apiId)}/${encodeURIComponent(documentId)}`, {
        query: { ...(o?.locale !== undefined ? { locale: o.locale } : {}), ...(o?.fallback !== undefined ? { fallback: o.fallback } : {}) },
      });
      return r?.data ?? null;
    } catch (e) {
      if (isApiError(e) && e.status === 404) return null;
      throw e;
    }
  }
  async function bySlug<T>(apiId: string, slug: string, o?: ReadOptions): Promise<T | null> {
    const r = await list<T>(apiId, { ...o, filter: { slug }, limit: 1 });
    return r.data[0] ?? null;
  }
  async function byIds<T>(apiId: string, ids: string[], o?: ReadOptions): Promise<T[]> {
    const unique = [...new Set(ids)];
    const found = new Map<string, T>();
    for (let i = 0; i < unique.length; i += MAX_IDS) {
      const r = await list<T>(apiId, { ...o, filter: { documentId: { in: unique.slice(i, i + MAX_IDS) } }, limit: MAX_IDS });
      for (const e of r.data) found.set((e as { documentId: string }).documentId, e);
    }
    return unique.flatMap((id) => (found.has(id) ? [found.get(id) as T] : []));
  }
  return { list, get, bySlug, byIds };
}

/** Public delivery assets: `GET /api/content/assets?ids=a,b` in chunks of 100 (same parsing as core/blocks `fetchers.ts`). */
export function createAssets(client: Pick<Client, 'request'>): AssetsClient {
  return {
    async byIds(ids) {
      const unique = [...new Set(ids)];
      const out: AssetRef[] = [];
      for (let i = 0; i < unique.length; i += MAX_IDS) {
        const r = await client.request<{ data?: Record<string, unknown>[] }>('GET', '/api/content/assets', { query: { ids: unique.slice(i, i + MAX_IDS) } });
        for (const a of Array.isArray(r?.data) ? r.data : []) {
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
    },
  };
}

export type { FilterValue };
