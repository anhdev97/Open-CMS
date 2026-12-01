import { describe, expect, it, vi } from 'vitest';
import { ApiError, createClient, errorMessage, isApiError } from '../src/index';

type Call = { url: string; init: RequestInit };

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

describe('createClient().request', () => {
  it('sends a JSON body with content-type and Accept-Language; no automatic locale query on POST', async () => {
    const m = mockFetch(() => json(200, { ok: true }));
    const client = createClient({ baseUrl: 'https://api.example.com/', locale: 'vi-VN', fetch: m.fetch });
    const out = await client.request<{ ok: boolean }>('POST', '/api/things', { body: { a: 1 }, query: { q: 'x y', skip: undefined } });
    expect(out).toEqual({ ok: true });
    const { url, init } = m.calls[0];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://api.example.com/api/things');
    expect(u.searchParams.get('q')).toBe('x y');
    expect(u.searchParams.has('skip')).toBe(false);
    expect(u.searchParams.has('locale')).toBe(false);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ a: 1 }));
    expect(header(init, 'content-type')).toBe('application/json');
    expect(header(init, 'accept-language')).toBe('vi-VN');
  });

  it('adds the locale query on GET; query { locale: null } suppresses it', async () => {
    const m = mockFetch(() => json(200, {}));
    const client = createClient({ baseUrl: 'https://api.example.com', locale: 'vi-VN', fetch: m.fetch });
    await client.request('GET', '/x');
    await client.request('GET', '/x', { query: { locale: null } });
    expect(new URL(m.calls[0].url).searchParams.get('locale')).toBe('vi-VN');
    expect(new URL(m.calls[1].url).searchParams.has('locale')).toBe(false);
    expect(header(m.calls[1].init, 'accept-language')).toBe('vi-VN');
  });

  it('merges the query with one already in the path', async () => {
    const m = mockFetch(() => json(200, {}));
    const client = createClient({ baseUrl: 'https://api.example.com', locale: 'vi-VN', fetch: m.fetch });
    await client.request('GET', '/x?foo=1', { query: { a: 'b' } });
    const u = new URL(m.calls[0].url);
    expect(u.pathname).toBe('/x');
    expect([...u.searchParams].sort()).toEqual([['a', 'b'], ['foo', '1'], ['locale', 'vi-VN']]);
    await client.request('GET', '/y?locale=en-US');
    expect(new URL(m.calls[1].url).searchParams.getAll('locale')).toEqual(['en-US']);
  });

  it('encodes arrays comma-joined and Dates as ISO; rejects plain objects', async () => {
    const m = mockFetch(() => json(200, {}));
    const client = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch });
    const d = new Date('2026-12-01T10:00:00Z');
    await client.request('GET', '/x', { query: { ids: ['a', 'b', 3], at: d, n: 0, flag: false } });
    const p = new URL(m.calls[0].url).searchParams;
    expect(p.get('ids')).toBe('a,b,3');
    expect(p.get('at')).toBe('2026-12-01T10:00:00.000Z');
    expect(p.get('n')).toBe('0');
    expect(p.get('flag')).toBe('false');
    await expect(client.request('GET', '/x', { query: { filter: { a: 1 } } })).rejects.toThrow(new TypeError('query value for filter must be a scalar or array'));
  });

  it('normalizes a path without a leading slash', async () => {
    const m = mockFetch(() => json(200, {}));
    await createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch }).request('GET', 'api/x');
    expect(m.calls[0].url).toBe('https://api.example.com/api/x');
  });

  it('a failing body stream gives network_error', async () => {
    const m = mockFetch(() => {
      const body = new ReadableStream({ start(c) { c.error(new TypeError('terminated')); } });
      return new Response(body, { status: 200 });
    });
    const err = await createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch }).request('GET', '/x').catch((e) => e);
    expect(isApiError(err)).toBe(true);
    expect(err).toMatchObject({ status: 0, code: 'network_error' });
  });

  it('keeps an explicit locale query over the client locale', async () => {
    const m = mockFetch(() => json(200, {}));
    const client = createClient({ baseUrl: 'https://api.example.com', locale: 'vi-VN', fetch: m.fetch });
    await client.request('GET', '/x', { query: { locale: 'en-US' } });
    expect(new URL(m.calls[0].url).searchParams.getAll('locale')).toEqual(['en-US']);
  });

  it('cookie mode never sends Authorization; credentials include for another origin', async () => {
    const m = mockFetch(() => json(200, {}));
    const getAccessToken = vi.fn(() => 'secret');
    const client = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch, getAccessToken });
    await client.request('GET', '/x');
    expect(header(m.calls[0].init, 'authorization')).toBeNull();
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(m.calls[0].init.credentials).toBe('include');
    expect(client.options.auth).toBe('cookie');
  });

  it('cookie mode uses same-origin credentials for an empty baseUrl or the page origin', async () => {
    const m = mockFetch(() => json(200, {}));
    vi.stubGlobal('location', new URL('https://shop.example.com/cart'));
    try {
      await createClient({ fetch: m.fetch }).request('GET', '/x');
      await createClient({ baseUrl: 'https://shop.example.com', fetch: m.fetch }).request('GET', '/x');
      await createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch }).request('GET', '/x');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(m.calls.map((c) => c.init.credentials)).toEqual(['same-origin', 'same-origin', 'include']);
    expect(m.calls[0].url).toBe('/x');
  });

  it('bearer mode adds Authorization only when the token is non-null', async () => {
    const m = mockFetch(() => json(200, {}));
    let token: string | null = null;
    const client = createClient({ baseUrl: 'https://api.example.com', auth: 'bearer', fetch: m.fetch, getAccessToken: async () => token });
    await client.request('GET', '/x');
    token = 'tok-1';
    await client.request('GET', '/x');
    expect(header(m.calls[0].init, 'authorization')).toBeNull();
    expect(header(m.calls[1].init, 'authorization')).toBe('Bearer tok-1');
  });

  it('bearer client with a cross-origin baseUrl still sends Authorization on its own paths (page on another origin)', async () => {
    vi.stubGlobal('location', new URL('https://www.shop.com/cart'));
    try {
      const m = mockFetch(() => json(200, {}));
      const client = createClient({ baseUrl: 'https://api.shop.com', auth: 'bearer', fetch: m.fetch, getAccessToken: () => 'tok-x' });
      await client.request('GET', '/api/customer/auth/me');
      await client.request('POST', 'api/actions/add-to-cart', { body: {} });
      await client.request('GET', 'https://evil.com/x');
      expect(m.calls[0].url).toBe('https://api.shop.com/api/customer/auth/me');
      expect(header(m.calls[0].init, 'authorization')).toBe('Bearer tok-x');
      expect(m.calls[1].url).toBe('https://api.shop.com/api/actions/add-to-cart');
      expect(header(m.calls[1].init, 'authorization')).toBe('Bearer tok-x');
      expect(header(m.calls[2].init, 'authorization')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('merges client and request headers and passes cache / next / signal through', async () => {
    const m = mockFetch(() => json(200, {}));
    const client = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch, headers: { 'x-a': '1', cookie: 'c=1' } });
    const ac = new AbortController();
    await client.request('GET', '/x', { headers: { 'x-b': '2' }, cache: 'no-store', next: { revalidate: 60, tags: ['t'] }, signal: ac.signal });
    const init = m.calls[0].init as RequestInit & { next?: unknown };
    expect(header(init, 'x-a')).toBe('1');
    expect(header(init, 'x-b')).toBe('2');
    expect(header(init, 'cookie')).toBe('c=1');
    expect(init.cache).toBe('no-store');
    expect(init.next).toEqual({ revalidate: 60, tags: ['t'] });
    expect(init.signal).toBe(ac.signal);
    expect(init.body).toBeUndefined();
  });

  it('returns undefined for 204 and empty bodies', async () => {
    const m = mockFetch((c) => (c.url.endsWith('/a') ? new Response(null, { status: 204 }) : new Response('', { status: 200 })));
    const client = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch });
    expect(await client.request('DELETE', '/a')).toBeUndefined();
    expect(await client.request('POST', '/b')).toBeUndefined();
  });

  it('turns an API error body into ApiError with status, code and issues', async () => {
    const m = mockFetch(() => json(429, { error: { code: 'rate_limited', message: 'x' } }));
    const client = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch });
    const err = await client.request('POST', '/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(isApiError(err)).toBe(true);
    expect(err).toMatchObject({ status: 429, code: 'rate_limited', message: 'x' });

    const m2 = mockFetch(() => json(422, { error: { code: 'validation_failed', message: 'bad', issues: [{ path: ['input', 'qty'], message: 'too big' }] } }));
    const err2 = await createClient({ baseUrl: 'https://api.example.com', fetch: m2.fetch }).request('POST', '/x').catch((e) => e);
    expect((err2 as { issues: unknown }).issues).toEqual([{ path: ['input', 'qty'], message: 'too big' }]);
  });

  it('an HTML error page gives code http_<status>', async () => {
    const m = mockFetch(() => new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway', headers: { 'content-type': 'text/html' } }));
    const err = await createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch }).request('GET', '/x').catch((e) => e);
    expect(isApiError(err)).toBe(true);
    expect(err).toMatchObject({ status: 502, code: 'http_502' });
  });

  it('a rejected fetch gives code network_error', async () => {
    const m = mockFetch(() => Promise.reject(new TypeError('fetch failed')));
    const err = await createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch }).request('GET', '/x').catch((e) => e);
    expect(isApiError(err)).toBe(true);
    expect(err).toMatchObject({ status: 0, code: 'network_error' });
  });

  it('an aborted request rethrows the abort error', async () => {
    const ac = new AbortController();
    ac.abort();
    const m = mockFetch(() => Promise.reject(new DOMException('aborted', 'AbortError')));
    const err = await createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch }).request('GET', '/x', { signal: ac.signal }).catch((e) => e);
    expect(isApiError(err)).toBe(false);
    expect((err as Error).name).toBe('AbortError');
  });

  it('exposes frozen resolved options', () => {
    const client = createClient({ baseUrl: 'https://api.example.com//' });
    expect(client.options).toMatchObject({ baseUrl: 'https://api.example.com', auth: 'cookie' });
    expect(Object.isFrozen(client.options)).toBe(true);
    expect(createClient().options.baseUrl).toBe('');
  });
});

describe('errorMessage', () => {
  it('gives the vi-VN text for a known code', () => {
    const viText = errorMessage('invalid_code', 'vi-VN');
    const en = errorMessage('invalid_code', 'en-US');
    expect(viText).not.toBe(en);
    expect(viText).toMatch(/Mã/);
    expect(errorMessage('invalid_code', 'vi')).toBe(viText);
    expect(errorMessage('invalid_code')).toBe(en);
  });

  it('accepts an ApiError', () => {
    expect(errorMessage(new ApiError(429, 'rate_limited', 'x'), 'en-US')).toBe(errorMessage('rate_limited', 'en-US'));
  });

  it('has en-US and vi-VN texts for every standard code', () => {
    const codes = [
      'invalid_identifier', 'identifier_kind_disabled', 'method_disabled', 'invalid_code', 'invalid_credentials',
      'account_disabled', 'rate_limited', 'weak_password', 'validation_failed', 'unauthenticated', 'login_expired',
      'invalid_state', 'unknown_action', 'action_failed', 'network_error',
    ];
    const generic = { en: errorMessage('no_such_code', 'en-US'), vi: errorMessage('no_such_code', 'vi-VN') };
    for (const c of codes) {
      expect(errorMessage(c, 'en-US'), c).not.toBe(generic.en);
      expect(errorMessage(c, 'vi-VN'), c).not.toBe(generic.vi);
    }
  });

  it('falls back to a generic text for unknown codes and non-API errors', () => {
    const generic = errorMessage('no_such_code', 'en-US');
    expect(generic.length).toBeGreaterThan(0);
    expect(errorMessage(new Error('internal detail'), 'en-US')).toBe(generic);
    expect(errorMessage(undefined)).toBe(generic);
  });

  it('lets messages override and extend the built-ins', () => {
    const extra = { invalid_code: { 'vi-VN': 'Sai mã rồi' }, out_of_stock: { 'en-US': 'Sold out' } };
    expect(errorMessage('invalid_code', 'vi-VN', extra)).toBe('Sai mã rồi');
    expect(errorMessage('invalid_code', 'en-US', extra)).toBe(errorMessage('invalid_code', 'en-US'));
    expect(errorMessage('out_of_stock', 'en-US', extra)).toBe('Sold out');
    expect(errorMessage('out_of_stock', 'vi-VN', extra)).toBe('Sold out');
  });
});
