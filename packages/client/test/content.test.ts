import { describe, expect, it, vi } from 'vitest';
import { createClient, createContentApi, setDefaultClientFactory } from '../src/index';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mock(respond: (url: string) => Response) {
  const urls: string[] = [];
  const fn = vi.fn(async (url: string | URL | Request) => {
    urls.push(String(url));
    return respond(String(url));
  });
  return { fetch: fn as unknown as typeof fetch, urls };
}

describe('client.content', () => {
  it('list encodes filter / in / sort / limit exactly as parseListQuery accepts', async () => {
    const m = mock(() => json(200, { data: [{ documentId: 'a' }], meta: { total: 1 } }));
    const client = createClient({ fetch: m.fetch });
    const r = await client.content.list('product', { filter: { brand: 'b1', documentId: { in: ['a', 'b'] } }, sort: 'name', limit: 5 });
    expect(m.urls[0]).toBe('/api/content/product?filter[brand]=b1&filter[documentId][in]=a,b&sort=name&limit=5');
    expect(r).toEqual({ data: [{ documentId: 'a' }], meta: { total: 1 } });
  });

  it('list passes offset, locale and fallback; explicit locale beats the client locale', async () => {
    const m = mock(() => json(200, { data: [], meta: {} }));
    const client = createClient({ fetch: m.fetch, locale: 'en-US' });
    await client.content.list('p', { offset: 10, locale: 'vi-VN', fallback: 'en-US', filter: { n: 3, on: false } });
    const p = new URL(m.urls[0], 'http://x').searchParams;
    expect(p.getAll('locale')).toEqual(['vi-VN']);
    expect([p.get('offset'), p.get('fallback'), p.get('filter[n]'), p.get('filter[on]')]).toEqual(['10', 'en-US', '3', 'false']);
  });

  it('get returns the entry data, null on 404, rethrows other errors', async () => {
    const m = mock((u) =>
      u.includes('/missing') ? json(404, { error: { code: 'not_found', message: 'nope' } }) : u.includes('/boom') ? json(500, {}) : json(200, { data: { documentId: 'x' } }),
    );
    const client = createClient({ fetch: m.fetch });
    expect(await client.content.get('product', 'x')).toEqual({ documentId: 'x' });
    expect(await client.content.get('product', 'missing')).toBeNull();
    await expect(client.content.get('product', 'boom')).rejects.toMatchObject({ status: 500 });
    expect(m.urls[0]).toBe('/api/content/product/x');
  });

  it('bySlug returns the first entry or null', async () => {
    const m = mock((u) => json(200, u.includes('filter[slug]=a') ? { data: [{ slug: 'a' }, { slug: 'a2' }], meta: {} } : { data: [], meta: {} }));
    const client = createClient({ fetch: m.fetch });
    expect(await client.content.bySlug('product', 'a')).toEqual({ slug: 'a' });
    expect(await client.content.bySlug('product', 'zz')).toBeNull();
    expect(m.urls[0]).toContain('filter[slug]=a');
    expect(m.urls[0]).toContain('limit=1');
  });

  it('byIds chunks by 100, keeps the order of ids and omits missing', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `id${i}`);
    const m = mock((u) => {
      const asked = new URL(u, 'http://x').searchParams.get('filter[documentId][in]')!.split(',');
      // answer reversed and without id3
      return json(200, { data: asked.filter((i) => i !== 'id3').reverse().map((documentId) => ({ documentId })), meta: {} });
    });
    const client = createClient({ fetch: m.fetch });
    const out = await client.content.byIds<{ documentId: string }>('product', ids);
    expect(m.urls).toHaveLength(2);
    expect(new URL(m.urls[0], 'http://x').searchParams.get('limit')).toBe('100');
    expect(out.map((e) => e.documentId)).toEqual(ids.filter((i) => i !== 'id3'));
    expect(await client.content.byIds('product', [])).toEqual([]);
    expect(m.urls).toHaveLength(2);
  });
});

describe('client.assets.byIds', () => {
  it('calls GET /api/content/assets?ids= in chunks of 100 and keeps only items with string id and url', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `a${i}`);
    const m = mock((u) => {
      const asked = new URL(u, 'http://x').searchParams.get('ids')!.split(',');
      const data = asked.map((id) => ({ id, url: `/f/${id}`, alt: 'A', width: 10, height: 20, mimeType: 'image/png' }));
      if (asked[0] === 'a0') data.push({ id: 'bad' } as never, { url: '/nope' } as never);
      return json(200, { data });
    });
    const client = createClient({ fetch: m.fetch });
    const out = await client.assets.byIds(ids);
    expect(m.urls).toHaveLength(2);
    expect(m.urls[0].startsWith('/api/content/assets?ids=a0,a1,')).toBe(true);
    expect(new URL(m.urls[1], 'http://x').searchParams.get('ids')!.split(',')).toHaveLength(50);
    expect(out).toHaveLength(150);
    expect(out[0]).toEqual({ id: 'a0', url: '/f/a0', alt: 'A', width: 10, height: 20 });
    expect(await client.assets.byIds([])).toEqual([]);
    expect(m.urls).toHaveLength(2);
  });
});

describe('createContentApi', () => {
  type M = { product: { slug: string | null; name: string }; post: { title: string } };

  it('uses the default client factory, and with(client) binds another client', async () => {
    const a = mock(() => json(200, { data: [], meta: {} }));
    const b = mock(() => json(200, { data: [], meta: {} }));
    setDefaultClientFactory(() => createClient({ fetch: a.fetch }));
    const api = createContentApi<M>();
    await api.product.list({ filter: { slug: 'x' } });
    expect(a.urls[0]).toBe('/api/content/product?filter[slug]=x');
    await api.with(createClient({ fetch: b.fetch })).post.list();
    expect(b.urls[0]).toBe('/api/content/post');
    expect(a.urls).toHaveLength(1);
  });

  it('rejects unknown filter fields at the type level', () => {
    const api = createContentApi<M>();
    const never = () => {
      api.product.list({ filter: { slug: 'x' } });
      // @ts-expect-error `nope` is not a field of product
      api.product.list({ filter: { nope: 1 } });
    };
    expect(typeof never).toBe('function');
  });
});

describe('request with absolute URLs', () => {
  it('does not prefix a slash or the base URL onto absolute or protocol-relative paths', async () => {
    const m = mock(() => json(200, {}));
    const client = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch });
    await client.request('GET', 'https://other.example.com/x?a=1', { query: { b: 2 } });
    await client.request('GET', '//cdn.example.com/y');
    expect(m.urls[0]).toBe('https://other.example.com/x?a=1&b=2');
    expect(m.urls[1]).toBe('//cdn.example.com/y');
  });
});

describe('createContentApi proxy', () => {
  it('returns undefined for then so it can be returned from an async function', async () => {
    const api = createContentApi<{ product: { slug: string } }>();
    expect((api as unknown as { then?: unknown }).then).toBeUndefined();
    const out = await (async () => api)();
    expect(typeof out.product.list).toBe('function');
  });
});
