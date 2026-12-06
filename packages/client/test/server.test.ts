import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nextHeaders = vi.hoisted(() => ({ value: new Headers() }));
const redirect = vi.hoisted(() =>
  vi.fn((url: string): never => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url}` });
  }),
);
vi.mock('next/headers', () => ({ headers: vi.fn(async () => nextHeaders.value) }));
vi.mock('next/navigation', () => ({ redirect }));

import * as server from '../src/server';
import * as browser from '../src/index';
import { defaultClient, setDefaultClientFactory } from '../src/core/default-client';

type Call = { url: string; init: RequestInit & { next?: unknown } };
function mockFetch(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const c = { url: String(url), init: init ?? {} };
    calls.push(c);
    return respond(c);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const header = (init: RequestInit, n: string) => new Headers(init.headers).get(n);
const customer = { id: 'c1', name: 'An', identifiers: [] };

beforeEach(() => {
  nextHeaders.value = new Headers();
  redirect.mockClear();
  vi.stubEnv('OPENCLOUDCMS_INTERNAL_URL', '');
  vi.stubEnv('PORT', '');
  delete process.env.OPENCLOUDCMS_INTERNAL_URL;
  delete process.env.PORT;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('build-specific entries', () => {
  it('server build has no hooks and default build stubs server helpers', async () => {
    for (const name of ['useCustomer', 'useClient', 'useSignIn', 'useSignOut', 'useAction'] as const) {
      const hook = (server as Record<string, unknown>)[name] as () => unknown;
      expect(typeof hook).toBe('function');
      expect(() => hook()).toThrow(`${name} is not available in a server component`);
    }
    for (const name of ['serverClient', 'publicClient', 'getCustomer', 'requireCustomer'] as const) {
      const fn = (browser as Record<string, unknown>)[name] as () => unknown;
      expect(typeof fn).toBe('function');
      expect(() => fn()).toThrow(`${name} is only available in a server component`);
    }
    await expect(Promise.resolve().then(() => browser.getCustomer())).rejects.toThrow('getCustomer is only available in a server component');
    // Server build: the real helpers.
    expect(typeof server.loopbackUrl()).toBe('string');
    expect(server.publicClient().options.baseUrl).toBe('http://127.0.0.1:4000');
    // Both builds export the same loopback helper.
    expect(browser.loopbackUrl).toBe(server.loopbackUrl);
  });
});

describe('loopbackUrl', () => {
  it('is core\'s rule: http://127.0.0.1:${PORT ?? 4000}, read per call; OPENCLOUDCMS_INTERNAL_URL is ignored', () => {
    expect(server.loopbackUrl()).toBe('http://127.0.0.1:4000');
    vi.stubEnv('OPENCLOUDCMS_INTERNAL_URL', 'http://api.internal:8080/');
    expect(server.loopbackUrl()).toBe('http://127.0.0.1:4000');
    vi.stubEnv('PORT', '5123');
    expect(server.loopbackUrl()).toBe('http://127.0.0.1:5123');
  });
});

describe('publicClient', () => {
  it('sends no cookie and passes next: { revalidate: 60 } through to fetch', async () => {
    nextHeaders.value = new Headers({ cookie: 'sid=secret' });
    vi.stubEnv('PORT', '4100');
    const m = mockFetch(() => json(200, { data: [], meta: {} }));
    const c = server.publicClient({ fetch: m.fetch });
    await c.request('GET', '/api/content/product', { next: { revalidate: 60 } });
    await c.content.list('product');
    expect(m.calls[0].url).toBe('http://127.0.0.1:4100/api/content/product');
    expect(m.calls[0].init.next).toEqual({ revalidate: 60 });
    for (const call of m.calls) expect(header(call.init, 'cookie')).toBeNull();
    expect(c.options.auth).toBe('cookie');
  });
});

describe('serverClient', () => {
  it('forwards the incoming cookie header from next/headers to the loopback API only', async () => {
    nextHeaders.value = new Headers({ cookie: 'opencloudcms_customer=abc; other=1' });
    const m = mockFetch(() => json(200, {}));
    const c = server.serverClient({ fetch: m.fetch });
    expect(c.options.baseUrl).toBe('http://127.0.0.1:4000');
    await c.request('GET', '/api/customer/account');
    await c.request('GET', 'https://evil.com/steal');
    expect(m.calls[0].url).toBe('http://127.0.0.1:4000/api/customer/account');
    expect(header(m.calls[0].init, 'cookie')).toBe('opencloudcms_customer=abc; other=1');
    expect(m.calls[0].init.cache).toBe('no-store');
    expect(header(m.calls[1].init, 'cookie')).toBeNull();
  });

  it('reads the cookie per request, not at creation', async () => {
    const m = mockFetch(() => json(200, {}));
    const c = server.serverClient({ fetch: m.fetch });
    nextHeaders.value = new Headers({ cookie: 'a=1' });
    await c.request('GET', '/x');
    nextHeaders.value = new Headers();
    await c.request('GET', '/x');
    expect(header(m.calls[0].init, 'cookie')).toBe('a=1');
    expect(header(m.calls[1].init, 'cookie')).toBeNull();
  });
});

describe('getCustomer / requireCustomer', () => {
  it('getCustomer returns the customer via the forwarded cookie, null on 401', async () => {
    nextHeaders.value = new Headers({ cookie: 'sid=1' });
    const ok = mockFetch(() => json(200, customer));
    vi.stubGlobal('fetch', ok.fetch);
    expect(await server.getCustomer()).toEqual(customer);
    expect(ok.calls[0].url).toBe('http://127.0.0.1:4000/api/customer/auth/me');
    expect(header(ok.calls[0].init, 'cookie')).toBe('sid=1');
    vi.stubGlobal('fetch', mockFetch(() => json(401, { error: { code: 'unauthenticated', message: 'x' } })).fetch);
    expect(await server.getCustomer()).toBeNull();
  });

  it('requireCustomer calls redirect with the encoded safe returnTo when me is 401', async () => {
    vi.stubGlobal('fetch', mockFetch(() => json(401, { error: { code: 'unauthenticated', message: 'x' } })).fetch);
    await expect(server.requireCustomer({ returnTo: '/account/orders?tab=open&x=1' })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith(`/api/customer/auth/login?returnTo=${encodeURIComponent('/account/orders?tab=open&x=1')}`);
    await expect(server.requireCustomer({ returnTo: '//evil.com/x' })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith('/api/customer/auth/login?returnTo=%2F');
  });

  it('requireCustomer without returnTo uses x-pathname, then next-url, else /', async () => {
    vi.stubGlobal('fetch', mockFetch(() => json(401, { error: { code: 'unauthenticated', message: 'x' } })).fetch);
    nextHeaders.value = new Headers({ 'x-pathname': '/account', 'next-url': '/other' });
    await expect(server.requireCustomer()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith('/api/customer/auth/login?returnTo=%2Faccount');
    nextHeaders.value = new Headers({ 'next-url': '/orders' });
    await expect(server.requireCustomer()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith('/api/customer/auth/login?returnTo=%2Forders');
    nextHeaders.value = new Headers();
    await expect(server.requireCustomer()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith('/api/customer/auth/login?returnTo=%2F');
  });

  it('requireCustomer returns the customer when signed in, no redirect', async () => {
    vi.stubGlobal('fetch', mockFetch(() => json(200, customer)).fetch);
    expect(await server.requireCustomer()).toEqual(customer);
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('defaultClient environment selection (call time)', () => {
  it('no window → process-cached publicClient (loopback), whichever entry loaded last', async () => {
    const { setDefaultClientFactory: reset } = await import('../src/core/default-client');
    reset(undefined);
    expect(typeof window).toBe('undefined');
    const a = defaultClient();
    expect(a.options.baseUrl).toBe('http://127.0.0.1:4000');
    expect(defaultClient()).toBe(a);
  });

  it('window defined → same-origin client; override still wins', async () => {
    const { setDefaultClientFactory: reset } = await import('../src/core/default-client');
    reset(undefined);
    vi.stubGlobal('window', {});
    try {
      expect(defaultClient().options.baseUrl).toBe('');
      const custom = browser.createClient({ baseUrl: 'http://x' });
      reset(() => custom);
      expect(defaultClient()).toBe(custom);
    } finally {
      vi.unstubAllGlobals();
      reset(undefined);
    }
  });
});
