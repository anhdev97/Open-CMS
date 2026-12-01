import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createClient } from '../src/index';

type Call = { url: string; method: string; body: unknown; init: RequestInit };

function mock(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const c = { url: String(url), method: String(init?.method), body: init?.body ? JSON.parse(String(init.body)) : undefined, init: init ?? {} };
    calls.push(c);
    return respond(c);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noContent = () => new Response(null, { status: 204 });
const header = (init: RequestInit, n: string) => new Headers(init.headers).get(n);

afterEach(() => vi.unstubAllGlobals());

describe('client.auth', () => {
  it('me() returns the customer, null on 401', async () => {
    const customer = { id: 'c1', name: null, identifiers: [{ id: 'i1', kind: 'email', value: 'a@b.com', verified: true }] };
    const ok = mock(() => json(200, customer));
    expect(await createClient({ fetch: ok.fetch }).auth.me()).toEqual(customer);
    expect([ok.calls[0].method, ok.calls[0].url]).toEqual(['GET', '/api/customer/auth/me']);
    const no = mock(() => json(401, { error: { code: 'unauthenticated', message: 'x' } }));
    expect(await createClient({ fetch: no.fetch }).auth.me()).toBeNull();
    const boom = mock(() => json(500, { error: { code: 'x', message: 'x' } }));
    await expect(createClient({ fetch: boom.fetch }).auth.me()).rejects.toBeInstanceOf(ApiError);
  });

  it('methods()', async () => {
    const m = mock(() => json(200, { email: { otp: true, password: false }, phone: null }));
    expect(await createClient({ fetch: m.fetch }).auth.methods()).toEqual({ email: { otp: true, password: false }, phone: null });
    expect([m.calls[0].method, m.calls[0].url]).toEqual(['GET', '/api/customer/auth/methods']);
  });

  it('otp / password interaction calls', async () => {
    const m = mock((c) => (c.url.endsWith('/otp') ? json(202, { resendAfterSec: 30 }) : json(200, { redirectTo: '/x' })));
    const a = createClient({ fetch: m.fetch }).auth;
    expect(await a.otp.request('u1', 'a@b.com')).toEqual({ resendAfterSec: 30 });
    expect(await a.otp.verify('u1', 'a@b.com', '123456', 'Lan')).toEqual({ redirectTo: '/x' });
    await a.otp.verify('u1', 'a@b.com', '123456');
    expect(await a.password.signIn('u1', 'a@b.com', ' pw ')).toEqual({ redirectTo: '/x' });
    expect(m.calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ['POST', '/oauth2/interaction/u1/customer/otp', { identifier: 'a@b.com' }],
      ['POST', '/oauth2/interaction/u1/customer/otp/verify', { identifier: 'a@b.com', code: '123456', name: 'Lan' }],
      ['POST', '/oauth2/interaction/u1/customer/otp/verify', { identifier: 'a@b.com', code: '123456' }],
      ['POST', '/oauth2/interaction/u1/customer/password', { identifier: 'a@b.com', password: ' pw ' }],
    ]);
  });

  it('uid is URL-encoded', async () => {
    const m = mock(() => json(202, { resendAfterSec: 1 }));
    await createClient({ fetch: m.fetch }).auth.otp.request('a/b', 'x@y.com');
    expect(m.calls[0].url).toBe('/oauth2/interaction/a%2Fb/customer/otp');
  });

  it('passwordReset request / confirm', async () => {
    const m = mock((c) => (c.url.endsWith('confirm') ? noContent() : json(202, { resendAfterSec: 60 })));
    const a = createClient({ fetch: m.fetch }).auth;
    expect(await a.passwordReset.request('a@b.com')).toEqual({ resendAfterSec: 60 });
    await a.passwordReset.confirm('a@b.com', '123456', 'newpass');
    expect(m.calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ['POST', '/api/customer/auth/password-reset', { identifier: 'a@b.com' }],
      ['POST', '/api/customer/auth/password-reset/confirm', { identifier: 'a@b.com', code: '123456', newPassword: 'newpass' }],
    ]);
  });

  it('signIn (cookie) assigns the BFF login URL with a safe returnTo', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/cart', search: '?a=1', origin: 'https://shop.test', href: 'https://shop.test/cart?a=1' });
    const c = createClient();
    c.auth.signIn();
    c.auth.signIn('/orders?x=1');
    c.auth.signIn('//evil.com');
    expect(assign.mock.calls.map((x) => x[0])).toEqual([
      '/api/customer/auth/login?returnTo=' + encodeURIComponent('/cart?a=1'),
      '/api/customer/auth/login?returnTo=' + encodeURIComponent('/orders?x=1'),
      '/api/customer/auth/login?returnTo=' + encodeURIComponent('/'),
    ]);
  });

  it('signIn in bearer mode throws unsupported_in_bearer_mode', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/', search: '', origin: 'https://shop.test', href: 'https://shop.test/' });
    const c = createClient({ auth: 'bearer', getAccessToken: () => 't' });
    try {
      c.auth.signIn('/x');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).code).toBe('unsupported_in_bearer_mode');
      expect(assign).not.toHaveBeenCalled();
    }
  });

  it('signOut posts logout and navigates unless navigate: false', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/', search: '', origin: 'https://shop.test', href: 'https://shop.test/' });
    const m = mock(() => json(200, { redirectTo: '/' }));
    const c = createClient({ fetch: m.fetch });
    expect(await c.auth.signOut({ navigate: false })).toEqual({ redirectTo: '/' });
    expect(assign).not.toHaveBeenCalled();
    await c.auth.signOut();
    expect(assign).toHaveBeenCalledWith('/');
    expect([m.calls[0].method, m.calls[0].url]).toEqual(['POST', '/api/customer/auth/logout']);
  });

  it('followRedirect refuses other origins', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, pathname: '/', search: '', origin: 'https://shop.test', href: 'https://shop.test/' });
    const c = createClient();
    for (const r of ['https://evil.com/x', '//evil.com', '/\\evil.com', 'javascript:alert(1)']) c.auth.followRedirect({ redirectTo: r });
    c.auth.followRedirect({ redirectTo: '/account' });
    c.auth.followRedirect({ redirectTo: 'https://shop.test/orders?x=1' });
    expect(assign.mock.calls.map((x) => x[0])).toEqual(['/', '/', '/', '/', '/account', 'https://shop.test/orders?x=1']);
  });
});

describe('client.account', () => {
  it('paths and bodies', async () => {
    const m = mock((c) => (c.url.endsWith('/password') ? noContent() : json(200, { id: 'c1' })));
    const a = createClient({ fetch: m.fetch }).account;
    await a.update({ name: 'Lan' });
    await a.update({ name: null });
    await a.password.set('newpass');
    await a.password.change('old', 'newpass');
    await a.identifiers.add('+84912345678');
    await a.identifiers.verify('+84912345678', '123456');
    await a.identifiers.remove('a/b');
    expect(m.calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ['PATCH', '/api/customer/account', { name: 'Lan' }],
      ['PATCH', '/api/customer/account', { name: null }],
      ['POST', '/api/customer/account/password', { newPassword: 'newpass' }],
      ['POST', '/api/customer/account/password', { currentPassword: 'old', newPassword: 'newpass' }],
      ['POST', '/api/customer/account/identifiers', { identifier: '+84912345678' }],
      ['POST', '/api/customer/account/identifiers/verify', { identifier: '+84912345678', code: '123456' }],
      ['DELETE', '/api/customer/account/identifiers/a%2Fb', undefined],
    ]);
  });
});

describe('credentials and Authorization only for the base origin', () => {
  it('absolute URL on another origin gets neither (cookie and bearer)', async () => {
    const m = mock(() => json(200, {}));
    const cookie = createClient({ baseUrl: 'https://api.example.com', fetch: m.fetch });
    await cookie.request('GET', 'https://api.example.com/a');
    await cookie.request('GET', 'https://other.example.org/a');
    await cookie.request('GET', '//other.example.org/a');
    const bearer = createClient({ baseUrl: 'https://api.example.com', auth: 'bearer', getAccessToken: () => 'tok', fetch: m.fetch });
    await bearer.request('GET', '/a');
    await bearer.request('GET', 'https://other.example.org/a');
    expect(m.calls.map((c) => [c.init.credentials ?? null, header(c.init, 'authorization')])).toEqual([
      ['include', null],
      [null, null],
      [null, null],
      [null, 'Bearer tok'],
      [null, null],
    ]);
  });

  it('same-origin baseUrl: an absolute URL to the page origin keeps credentials; elsewhere none', async () => {
    vi.stubGlobal('location', new URL('https://shop.example.com/cart'));
    const m = mock(() => json(200, {}));
    const c = createClient({ fetch: m.fetch });
    await c.request('GET', 'https://shop.example.com/a');
    await c.request('GET', 'https://other.example.org/a');
    expect(m.calls.map((x) => x.init.credentials ?? null)).toEqual(['same-origin', null]);
  });

  it('relative-looking paths that resolve cross-origin get no Authorization / credentials include', async () => {
    vi.stubGlobal('location', new URL('https://shop.example.com/cart'));
    const m = mock(() => json(200, {}));
    const bearer = createClient({ auth: 'bearer', getAccessToken: () => 'tok', fetch: m.fetch });
    for (const p of ['/\\evil.com', '/\t/evil.com', '/api/x']) await bearer.request('GET', p);
    const cookie = createClient({ fetch: m.fetch });
    for (const p of ['/\\evil.com', '/\t/evil.com', '/api/x']) await cookie.request('GET', p);
    expect(m.calls.map((c) => [header(c.init, 'authorization'), c.init.credentials ?? null])).toEqual([
      [null, null],
      [null, null],
      ['Bearer tok', null],
      [null, null],
      [null, null],
      [null, 'same-origin'],
    ]);
  });
});
