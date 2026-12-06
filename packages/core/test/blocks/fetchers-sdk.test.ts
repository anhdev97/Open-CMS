// core/blocks fetching runs on @opencloudcms/client (spec 2026-12-01 goal 3): same URLs and request options as
// before, errors are `FetchError` (a subclass of the SDK's `ApiError`), and the loopback rule is the SDK's.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, isApiError, loopbackUrl } from '@opencloudcms/client';
import { FetchError, adminFetcher, publicFetcher } from '../../blocks/src';
import { resolveBaseUrl } from '../../blocks/src/next/shared';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

type Call = { url: string; init: RequestInit };
function mockFetch(responder: (url: string) => { status?: number; body?: unknown } = () => ({})): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const { status = 200, body = { data: [] } } = responder(url);
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

/** Path and decoded query of a URL, query keys sorted (encoding and parameter order are not part of the contract). */
function shape(url: string): { path: string; query: Record<string, string> } {
  const u = new URL(url);
  return { path: u.origin + u.pathname, query: Object.fromEntries([...u.searchParams].sort(([a], [b]) => a.localeCompare(b))) };
}
const headersOf = (c: Call) => c.init.headers as Record<string, string>;

describe('core/blocks fetchers on @opencloudcms/client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('publicFetcher issues the same list / byIds / assets / detail-paths URLs as before, without credentials or cache', async () => {
    const calls = mockFetch((url) =>
      url.includes('/assets')
        ? { body: { data: [{ id: A, url: '/a.png', alt: 'x', width: 1, height: 2, extra: true }, { id: B }] } }
        : url.includes('/detail-paths')
          ? { body: { data: { product: { path: '/p', slugField: 'slug' } } } }
          : { body: { data: [{ documentId: A }] } },
    );
    const f = publicFetcher('http://h:4000/');
    await f.query('product', { filter: { slug: 'a b' }, sort: 'createdAt:desc', limit: 4 }, 'en-US');
    expect(await f.byIds('product', [A, B, A], 'vi-VN')).toEqual([{ documentId: A }]);
    expect(await f.assets([A, B])).toEqual([{ id: A, url: '/a.png', alt: 'x', width: 1, height: 2 }]);
    expect(await f.detailPaths!()).toEqual({ product: { path: '/p', slugField: 'slug' } });

    expect(calls.map((c) => shape(c.url))).toEqual([
      { path: 'http://h:4000/api/content/product', query: { 'filter[slug]': 'a b', limit: '4', locale: 'en-US', sort: 'createdAt:desc' } },
      { path: 'http://h:4000/api/content/product', query: { 'filter[documentId][in]': `${A},${B}`, limit: '100', locale: 'vi-VN' } },
      { path: 'http://h:4000/api/content/assets', query: { ids: `${A},${B}` } },
      { path: 'http://h:4000/api/content/opencloudcmsPage/detail-paths', query: {} },
    ]);
    for (const c of calls) {
      expect(c.init.credentials).toBeUndefined();
      expect(c.init.cache).toBeUndefined();
      expect(headersOf(c).accept).toBe('application/json');
      expect(headersOf(c).cookie).toBeUndefined();
      expect(headersOf(c).authorization).toBeUndefined();
    }
  });

  it('adminFetcher: draft URLs, no-store; the browser sends credentials, the server forwards the cookie (never to detail-paths)', async () => {
    const calls = mockFetch((url) => (url.includes('/detail-paths') ? { body: { data: {} } } : { body: { data: [] } }));
    const browser = adminFetcher('http://h');
    await browser.byIds('product', [A], 'en-US');
    await browser.assets([A]);
    await browser.privateApiIds!();
    const server = adminFetcher('http://h', { cookie: 'sid=1' });
    await server.query('product', { limit: 2 }, 'en-US');
    await server.detailPaths!();

    expect(calls.map((c) => shape(c.url))).toEqual([
      { path: 'http://h/api/admin/content/product', query: { 'filter[documentId][in]': A, limit: '100', locale: 'en-US', status: 'draft' } },
      { path: 'http://h/api/admin/assets', query: { ids: A } },
      { path: 'http://h/api/admin/content-types', query: {} },
      { path: 'http://h/api/admin/content/product', query: { limit: '2', locale: 'en-US', status: 'draft' } },
      { path: 'http://h/api/content/opencloudcmsPage/detail-paths', query: {} },
    ]);
    expect(calls.map((c) => c.init.cache)).toEqual(['no-store', 'no-store', 'no-store', 'no-store', 'no-store']);
    expect(calls.map((c) => c.init.credentials)).toEqual(['include', 'include', 'include', undefined, undefined]);
    expect(calls.map((c) => headersOf(c).cookie)).toEqual([undefined, undefined, undefined, 'sid=1', undefined]);
  });

  it('a 4xx throws FetchError (an ApiError) with the API message, status and code', async () => {
    mockFetch(() => ({ status: 400, body: { error: { code: 'not_indexed', message: 'not indexed' } } }));
    const err = await publicFetcher('http://h').query('product', { limit: 1 }, 'en-US').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchError);
    expect(err).toBeInstanceOf(ApiError);
    expect(isApiError(err)).toBe(true);
    expect(err).toMatchObject({ name: 'FetchError', message: 'not indexed', status: 400, code: 'not_indexed' });

    mockFetch(() => ({ status: 403, body: 'nope' }));
    await expect(adminFetcher('http://h').byIds('x', [A], 'en-US')).rejects.toMatchObject({ name: 'FetchError', status: 403, code: 'http_403' });
  });

  it('FetchError keeps its public constructor (message, status)', () => {
    const e = new FetchError('boom', 502);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ name: 'FetchError', message: 'boom', status: 502, code: 'http_502' });
  });

  it('resolveBaseUrl uses the SDK loopback rule, read per call; an explicit base URL wins (trailing / removed)', () => {
    vi.stubEnv('PORT', '4123');
    expect(resolveBaseUrl()).toBe(loopbackUrl());
    expect(resolveBaseUrl()).toBe('http://127.0.0.1:4123');
    vi.stubEnv('PORT', '5001');
    expect(resolveBaseUrl()).toBe('http://127.0.0.1:5001');
    expect(resolveBaseUrl('http://x:1//')).toBe('http://x:1');
  });

  const pkgRoot = path.join(__dirname, '..', '..');
  const built = fs.existsSync(path.join(pkgRoot, 'dist', 'blocks-cjs', 'index.js'));
  it.skipIf(!built)('the CommonJS blocks build (Nest) requires @opencloudcms/client and its FetchError is an ApiError', () => {
    const script = `
      const blocks = require('@opencloudcms/core/blocks');
      const sdk = require('@opencloudcms/client');
      const e = new blocks.FetchError('x', 404);
      process.stdout.write(JSON.stringify({
        api: e instanceof sdk.ApiError, name: e.name, fn: typeof blocks.publicFetcher, admin: typeof blocks.adminFetcher,
        sdk: require.resolve('@opencloudcms/client', { paths: [require.resolve('@opencloudcms/core/blocks')] }),
      }));
    `;
    const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: pkgRoot, encoding: 'utf8' }));
    expect(out).toMatchObject({ api: true, name: 'FetchError', fn: 'function', admin: 'function' });
    expect(out.sdk).toMatch(/client[/\\]dist[/\\]cjs[/\\]index\.js$/);
  });
});
