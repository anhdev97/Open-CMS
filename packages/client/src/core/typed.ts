import type { Client, FilterValue, ListResult, ReadOptions } from './types.js';
import { defaultClient } from './default-client.js';

type Scalar = string | number | boolean;
type FilterFor<E> = { [K in keyof E]?: Scalar | { in: (string | number)[] } } & { documentId?: FilterValue };

export interface TypedListOptions<E> {
  filter?: FilterFor<E>;
  sort?: string;
  limit?: number;
  offset?: number;
  locale?: string;
  fallback?: string;
}

export interface TypedContent<E> {
  list(o?: TypedListOptions<E>): Promise<ListResult<E>>;
  get(documentId: string, o?: ReadOptions): Promise<E | null>;
  bySlug(slug: string, o?: ReadOptions): Promise<E | null>;
  byIds(ids: string[], o?: ReadOptions): Promise<E[]>;
}

export type ContentApi<M extends Record<string, unknown>> = { [K in keyof M]: TypedContent<M[K]> } & {
  with(client: Client): ContentApi<M>;
};

/** Typed access to content types: `createContentApi<{ product: Product }>().product.list({ filter: { slug: 'x' } })`. */
export function createContentApi<M extends Record<string, unknown>>(bound?: Client): ContentApi<M> {
  const clientOf = () => bound ?? defaultClient();
  return new Proxy({} as ContentApi<M>, {
    get(_t, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key === 'with') return (c: Client) => createContentApi<M>(c);
      return {
        list: (o?: TypedListOptions<unknown>) => clientOf().content.list(key, o as never),
        get: (id: string, o?: ReadOptions) => clientOf().content.get(key, id, o),
        bySlug: (slug: string, o?: ReadOptions) => clientOf().content.bySlug(key, slug, o),
        byIds: (ids: string[], o?: ReadOptions) => clientOf().content.byIds(key, ids, o),
      };
    },
  });
}
