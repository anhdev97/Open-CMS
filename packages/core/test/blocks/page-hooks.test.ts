// Page lifecycle in `createCmsPage` (page-actions goal 10): Access (`customer` pages redirect to sign-in unless the
// visitor's `oc_customer` session is valid) and `definePageHooks({ beforeRender })`.
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const warn = console.warn;
  console.warn = (...a: unknown[]) => {
    if (!String(a[0]).startsWith('[Puck] AI agent detected')) warn(...a);
  };
});
const state = vi.hoisted(() => ({
  draft: false,
  cookies: {} as Record<string, string>,
  headers: {} as Record<string, string>,
}));
vi.mock('next/headers', () => ({
  draftMode: vi.fn(async () => ({ isEnabled: state.draft, enable: vi.fn(), disable: vi.fn() })),
  cookies: vi.fn(async () => ({
    get: (name: string) => (name in state.cookies ? { name, value: state.cookies[name] } : undefined),
    set: vi.fn(),
  })),
  headers: vi.fn(async () => new Headers(state.headers)),
}));
const nav = vi.hoisted(() => ({
  notFound: (() => {
    throw new Error('NEXT_NOT_FOUND');
  }) as () => never,
  redirect: ((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }) as (to: string) => never,
}));
const notFound = vi.fn(() => nav.notFound());
const redirect = vi.fn((to: string) => nav.redirect(to));
vi.mock('next/navigation', () => ({ notFound: () => notFound(), redirect: (to: string) => redirect(to), usePathname: () => '/' }));
vi.mock('../../blocks/src/next/overlay-route-watcher', () => ({ OverlayRouteWatcher: () => null }));
vi.mock('next/server', () => ({ connection: vi.fn(async () => undefined) }));
vi.mock('../../blocks/src/client/action-scope', async () => {
  const { createElement } = await import('react');
  return { ActionScope: ({ mode, children }: { mode: string; children?: ReactNode }) => createElement('i', { 'data-test-scope': mode }, children) };
});

import { defineBlocks, coreBlocks } from '../../blocks/src';
import { createCmsPage, definePageHooks, type PageHooks } from '../../blocks/src/next';

const BASE = 'http://api.local:4100';
const registry = defineBlocks(coreBlocks);

const heading = (text: string) => ({ type: 'Heading', props: { id: 'h1', _v: 1, text, level: 1, align: 'left' } });
const content = (text: string) => ({ format: 'puck', formatVersion: 24, data: { root: { props: {} }, content: [heading(text)] } });
const page = (over: Record<string, unknown> = {}) => ({
  documentId: 'p1',
  locale: 'en-US',
  title: 'Account',
  path: '/account',
  seo: null,
  layout: { baseId: null },
  access: 'customer',
  content: content('Members only'),
  ...over,
});
const alice = { id: 'c1', name: 'Alice', identifiers: [] };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
type Call = { url: URL; init: RequestInit; cookie: string | null };
const calls = (): Call[] =>
  fetchMock.mock.calls.map(([u, init]) => ({ url: new URL(u as string), init: (init ?? {}) as RequestInit, cookie: new Headers((init as RequestInit | undefined)?.headers).get('cookie') }));

/**
 * Fake API: by-path answers `{ access: 'customer' }` unless the request carries `oc_customer=good`; `/me` answers
 * Alice for the same cookie.
 */
function api(o: { body?: Record<string, unknown>; publicPage?: Record<string, unknown> } = {}) {
  fetchMock.mockImplementation(async (u: string, init: RequestInit = {}) => {
    const url = new URL(u);
    const cookie = new Headers(init.headers).get('cookie') ?? '';
    const good = /(?:^|;\s*)oc_customer=good(?:;|$)/.test(cookie);
    if (url.pathname === '/api/content/opencloudcmsPage/by-path') {
      const path = url.searchParams.get('path');
      if (path === '/about' && o.publicPage) return json(200, { data: o.publicPage });
      if (path !== '/account' && path !== '/products/shirt') return json(404, { error: { message: 'No page' } });
      return good ? json(200, o.body ?? { data: page() }) : json(200, { access: 'customer' });
    }
    if (url.pathname === '/api/customer/auth/me') return good ? json(200, alice) : json(401, { error: { code: 'unauthenticated', message: 'x' } });
    if (url.pathname === '/api/admin/meta') return json(200, { defaultLocale: 'en-US', locales: ['en-US'] });
    if (url.pathname === '/api/admin/content/opencloudcmsPage/by-path') return json(200, { data: page({ content: content('Draft body') }) });
    if (url.pathname === '/api/content/opencloudcmsPage/detail-paths') return json(200, { data: {} });
    return json(404, { error: { message: `unmocked ${u}` } });
  });
}

/** The visitor's request cookies (the `cookie` header the API sees forwarded, and `cookies()`). */
function visit(cookie: string) {
  state.headers = { cookie };
  state.cookies = Object.fromEntries(cookie.split(';').map((p) => p.trim().split('=') as [string, string]));
}

const params = (...path: string[]) => ({ params: Promise.resolve(path.length ? { path } : {}) });
async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(node as never);
  return new Response(prelude).text();
}

beforeEach(() => {
  state.draft = false;
  state.cookies = {};
  state.headers = {};
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  notFound.mockClear();
  redirect.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Access: customer pages', () => {
  const cms = createCmsPage({ blocks: registry, baseUrl: BASE });

  it('anonymous visitor → redirect to sign-in with returnTo, without sending any cookie', async () => {
    api();
    visit('oc_session=admin');
    await expect(cms.Page(params('account'))).rejects.toThrow('NEXT_REDIRECT /api/customer/auth/login?returnTo=%2Faccount');
    expect(redirect).toHaveBeenCalledWith('/api/customer/auth/login?returnTo=%2Faccount');
    expect(calls().every((c) => !c.cookie)).toBe(true);
    // No oc_customer cookie: no second, cookie-bearing lookup.
    expect(calls().filter((c) => c.url.pathname.endsWith('/by-path'))).toHaveLength(1);
  });

  it('visitor with a valid oc_customer: only that cookie is forwarded (no-store) and the page renders', async () => {
    api();
    visit('oc_session=admin; oc_customer=good; other=1');
    const out = await html(await cms.Page(params('account')));
    expect(out).toContain('Members only');
    expect(redirect).not.toHaveBeenCalled();
    const byPath = calls().filter((c) => c.url.pathname.endsWith('/by-path'));
    expect(byPath).toHaveLength(2);
    expect(byPath[0].cookie).toBeNull();
    expect(byPath[1].cookie).toBe('oc_customer=good');
    expect(byPath[1].init.cache).toBe('no-store');
    // The admin session never goes anywhere on the published site.
    expect(calls().every((c) => !c.cookie?.includes('oc_session'))).toBe(true);
  });

  it('expired oc_customer → redirect', async () => {
    api();
    visit('oc_customer=expired');
    await expect(cms.Page(params('account'))).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/api/customer/auth/login?returnTo=%2Faccount');
  });

  it('generateMetadata of a gated page reveals nothing (redirects too)', async () => {
    api();
    await expect(cms.generateMetadata(params('account'))).rejects.toThrow('NEXT_REDIRECT');
  });

  it('data blocks of a customer page are read without caching', async () => {
    api();
    visit('oc_customer=good');
    await html(await cms.Page(params('account')));
    const cached = calls().filter((c) => c.cookie && c.init.cache !== 'no-store');
    expect(cached).toEqual([]);
  });

  it('public pages keep their caching: one anonymous by-path call, no no-store, no cookie', async () => {
    api({ publicPage: page({ path: '/about', access: 'public', content: content('Public') }) });
    visit('oc_customer=good');
    const out = await html(await cms.Page(params('about')));
    expect(out).toContain('Public');
    const byPath = calls().filter((c) => c.url.pathname.endsWith('/by-path'));
    expect(byPath).toHaveLength(1);
    expect(byPath[0].cookie).toBeNull();
    expect(byPath[0].init.cache).not.toBe('no-store');
    expect(calls().some((c) => c.url.pathname === '/api/customer/auth/me')).toBe(false);
  });
});

describe('definePageHooks({ beforeRender })', () => {
  const make = (beforeRender: NonNullable<PageHooks['beforeRender']>) =>
    createCmsPage({ blocks: registry, baseUrl: BASE, pageHooks: definePageHooks({ beforeRender }) });

  it('definePageHooks returns its argument (typed)', () => {
    const h = { beforeRender: () => undefined };
    expect(definePageHooks(h)).toBe(h);
  });

  it('runs after Access with { path, locale, page, customer } and renders on void', async () => {
    api();
    visit('oc_customer=good');
    const hook = vi.fn(() => undefined);
    const out = await html(await make(hook).Page(params('account')));
    expect(out).toContain('Members only');
    expect(hook).toHaveBeenCalledTimes(1);
    const ctx = (hook.mock.calls[0] as unknown[])[0] as Record<string, any>;
    expect(ctx).toMatchObject({ path: '/account', locale: 'en-US', customer: alice });
    expect(ctx.page.documentId).toBe('p1');
    expect(ctx.entry).toBeUndefined();
  });

  it('not called for a gated page (Access redirects first)', async () => {
    api();
    const hook = vi.fn(() => undefined);
    await expect(make(hook).Page(params('account'))).rejects.toThrow('NEXT_REDIRECT');
    expect(hook).not.toHaveBeenCalled();
  });

  it('{ notFound: true } → notFound()', async () => {
    api();
    visit('oc_customer=good');
    await expect(make(() => ({ notFound: true })).Page(params('account'))).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalled();
  });

  it('{ redirect } → redirect(), also async', async () => {
    api();
    visit('oc_customer=good');
    await expect(make(async () => ({ redirect: '/elsewhere' })).Page(params('account'))).rejects.toThrow('NEXT_REDIRECT /elsewhere');
    expect(redirect).toHaveBeenCalledWith('/elsewhere');
  });

  it('generateMetadata follows the hook too (one hook call per request)', async () => {
    api();
    visit('oc_customer=good');
    await expect(make(() => ({ notFound: true })).generateMetadata(params('account'))).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('detail templates: ctx.entry is the route entry', async () => {
    api({ body: { data: page({ path: null, kind: 'detail' }), routeEntry: { documentId: 'e1', name: 'Shirt', active: false }, detail: { apiId: 'product' } } });
    visit('oc_customer=good');
    const hook = vi.fn((ctx: { entry?: Record<string, unknown> }) => (ctx.entry?.active === false ? { notFound: true as const } : undefined));
    await expect(make(hook).Page(params('products', 'shirt'))).rejects.toThrow('NEXT_NOT_FOUND');
    expect((hook.mock.calls[0] as unknown[])[0]).toMatchObject({ path: '/products/shirt', entry: { documentId: 'e1', name: 'Shirt' } });
  });

  it('public page: customer is null without an oc_customer cookie (no /me call)', async () => {
    api({ publicPage: page({ path: '/about', access: 'public' }) });
    const hook = vi.fn(() => undefined);
    await html(await make(hook).Page(params('about')));
    expect((hook.mock.calls[0] as unknown[])[0]).toMatchObject({ customer: null });
    expect(calls().some((c) => c.url.pathname === '/api/customer/auth/me')).toBe(false);
  });

  it('public page with an oc_customer cookie: customer is resolved (no-store, only that cookie)', async () => {
    api({ publicPage: page({ path: '/about', access: 'public' }) });
    visit('oc_session=admin; oc_customer=good');
    const hook = vi.fn(() => undefined);
    await html(await make(hook).Page(params('about')));
    expect((hook.mock.calls[0] as unknown[])[0]).toMatchObject({ customer: alice });
    const me = calls().find((c) => c.url.pathname === '/api/customer/auth/me')!;
    expect(me.cookie).toBe('oc_customer=good');
    expect(me.init.cache).toBe('no-store');
  });

  it('not called in the editor / draft preview (draft mode)', async () => {
    api();
    state.draft = true;
    visit('oc_session=admin');
    const hook = vi.fn(() => ({ notFound: true as const }));
    const out = await html(await make(hook).Page(params('account')));
    expect(out).toContain('Draft body');
    expect(hook).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});
