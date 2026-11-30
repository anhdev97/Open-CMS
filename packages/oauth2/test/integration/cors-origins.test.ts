import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CorsOriginsService } from '../../src/cors/cors-origins.service';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import { STOREFRONT_WEB, startCustomerInteraction } from '../support/customer';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';
const SHOP = 'https://shop.example';

describe('CORS origins managed in the admin', () => {
  let t: TestApp;
  let admin: string;
  let contenter: string;

  const api = async (path: string, o: { cookie?: string; method?: string; body?: unknown } = {}) => {
    const method = o.method ?? 'GET';
    const headers: Record<string, string> = { cookie: `oc_session=${o.cookie ?? admin}` };
    if (method !== 'GET') headers.origin = new URL(t.url).origin;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${t.url}${path}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined, redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
  };
  const preflight = (path: string, origin: string) =>
    fetch(`${t.url}${path}`, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' },
    });

  beforeAll(async () => {
    t = await createTestApp({}, { auth: { storefront: { enabled: true } } });
    const users = t.app.get(UserService);
    await users.create({ email: 'admin@x.com', name: 'Admin', password: PW });
    const gid = (await t.db.selectFrom('auth_groups').select('id').where('key', '=', 'contenter').executeTakeFirstOrThrow()).id;
    await users.create({ email: 'content@x.com', name: 'C', password: PW, groupIds: [gid] });
    admin = (await loginAs(t, 'admin@x.com', PW)).sessionCookie!;
    contenter = (await loginAs(t, 'content@x.com', PW)).sessionCookie!;
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('needs settings.cors', async () => {
    expect((await api('/api/admin/cors-origins', { cookie: contenter })).status).toBe(403);
    const r = await api('/api/admin/cors-origins');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.body).toEqual({ data: [] });
  });

  it('validates origins and redirect URIs', async () => {
    const bad = async (body: unknown, code: string, status = 422) => {
      const r = await api('/api/admin/cors-origins', { method: 'POST', body });
      expect(r.status, JSON.stringify(body)).toBe(status);
      expect(r.body.error.code, JSON.stringify(body)).toBe(code);
    };
    await bad({ origin: 'http://shop.example', allowCustomer: true }, 'invalid_origin');
    await bad({ origin: 'https://shop.example/path' }, 'invalid_origin');
    await bad({ origin: 'https://shop.example?x=1' }, 'invalid_origin');
    await bad({ origin: 'ftp://shop.example' }, 'invalid_origin');
    await bad({ origin: 'not a url' }, 'invalid_origin');
    await bad({ origin: SHOP, allowCustomer: true, redirectUris: ['https://other.example/cb'] }, 'invalid_redirect_uri');
    await bad({ origin: SHOP, allowCustomer: true, redirectUris: [`${SHOP}/cb#frag`] }, 'invalid_redirect_uri');
    await bad({ origin: SHOP, extra: 1 }, 'validation_failed');
    // localhost and 127.0.0.1 may use http.
    const local = await api('/api/admin/cors-origins', { method: 'POST', body: { origin: 'http://LOCALHOST:3000/', label: 'dev' } });
    expect(local.status).toBe(201);
    expect(local.body.data).toMatchObject({ origin: 'http://localhost:3000', label: 'dev', allowContent: false, allowCustomer: false, redirectUris: [] });
    const loop = await api('/api/admin/cors-origins', { method: 'POST', body: { origin: 'http://127.0.0.1:5173' } });
    expect(loop.status).toBe(201);
    await bad({ origin: 'http://localhost:3000' }, 'origin_taken', 409);
    expect((await api(`/api/admin/cors-origins/${local.body.data.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await api(`/api/admin/cors-origins/${loop.body.data.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await api('/api/admin/cors-origins/nope', { method: 'DELETE' })).status).toBe(404);
  });

  it('customer scope: preflight allowed, no credentials, Vary: Origin; redirect URIs feed the web client; delete removes it', async () => {
    const created = await api('/api/admin/cors-origins', {
      method: 'POST',
      body: { origin: 'https://Shop.Example', label: 'Shop', allowCustomer: true },
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    expect(created.body.data).toMatchObject({ origin: SHOP, allowCustomer: true, allowContent: false });

    for (const path of ['/api/customer/auth/me', '/oauth2/token', '/oauth2/token/revocation', '/oauth2/me']) {
      const pre = await preflight(path, SHOP);
      expect(pre.status, path).toBe(204);
      expect(pre.headers.get('access-control-allow-origin'), path).toBe(SHOP);
      expect(pre.headers.get('access-control-allow-methods'), path).toBe('GET, POST, PATCH, DELETE, OPTIONS');
      expect(pre.headers.get('access-control-allow-headers'), path).toBe('Authorization, Content-Type');
      expect(pre.headers.get('access-control-allow-credentials'), path).toBeNull();
      expect(pre.headers.get('vary'), path).toMatch(/Origin/i);
    }
    // An actual (non-preflight) call keeps the CORS headers so the browser can read the answer (here an error).
    const tok = await fetch(`${t.url}/oauth2/token`, {
      method: 'POST',
      headers: { origin: SHOP, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=nope&client_id=opencloudcms-storefront-web',
    });
    expect(tok.headers.get('access-control-allow-origin')).toBe(SHOP);
    expect(tok.headers.get('access-control-allow-credentials')).toBeNull();
    const me = await fetch(`${t.url}/api/customer/auth/me`, { headers: { origin: SHOP } });
    expect(me.headers.get('access-control-allow-origin')).toBe(SHOP);

    // Another origin: no CORS headers, still Vary.
    const other = await preflight('/api/customer/auth/me', 'https://evil.example');
    expect(other.status).toBe(204);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    expect(other.headers.get('vary')).toMatch(/Origin/i);
    const otherTok = await preflight('/oauth2/token', 'https://evil.example');
    expect(otherTok.headers.get('access-control-allow-origin')).toBeNull();
    // oidc-provider's own CORS does not step in for an origin the admin did not allow.
    const evilTok = await fetch(`${t.url}/oauth2/token`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=nope&client_id=opencloudcms-storefront-mobile',
    });
    expect(evilTok.headers.get('access-control-allow-origin')).toBeNull();

    // No redirect URIs yet → the web client does not exist.
    await expect(startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB, redirectUri: `${SHOP}/auth/cb` })).rejects.toThrow(/400/);
    const patched = await api(`/api/admin/cors-origins/${id}`, { method: 'PATCH', body: { redirectUris: [`${SHOP}/auth/cb`] } });
    expect(patched.status).toBe(200);
    expect(patched.body.data.redirectUris).toEqual([`${SHOP}/auth/cb`]);
    expect((await startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB, redirectUri: `${SHOP}/auth/cb` })).uid).toBeTruthy();
    // A patched origin re-checks the stored redirect URIs.
    const moved = await api(`/api/admin/cors-origins/${id}`, { method: 'PATCH', body: { origin: 'https://shop2.example' } });
    expect(moved.status).toBe(422);
    expect(moved.body.error.code).toBe('invalid_redirect_uri');

    const audits = await t.db.selectFrom('auth_audit_events').select(['type', 'actor_id']).where('type', 'like', 'cors.%').execute();
    expect(audits.map((a) => a.type)).toEqual(expect.arrayContaining(['cors.create', 'cors.update', 'cors.delete']));
    expect(audits.every((a) => !!a.actor_id)).toBe(true);

    expect((await api(`/api/admin/cors-origins/${id}`, { method: 'DELETE' })).status).toBe(204);
    // Immediately after the instance's own write: no CORS, web client gone.
    const after = await preflight('/api/customer/auth/me', SHOP);
    expect(after.headers.get('access-control-allow-origin')).toBeNull();
    expect(after.headers.get('vary')).toMatch(/Origin/i);
    await expect(startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB, redirectUri: `${SHOP}/auth/cb` })).rejects.toThrow(/400/);
  });

  it('content-only origin gets no customer CORS; allows() reports the scopes', async () => {
    const r = await api('/api/admin/cors-origins', { method: 'POST', body: { origin: 'https://content.example', allowContent: true } });
    expect(r.status).toBe(201);
    const pre = await preflight('/api/customer/auth/me', 'https://content.example');
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    const svc = t.app.get(CorsOriginsService);
    expect(await svc.allows('https://content.example', 'content')).toBe(true);
    expect(await svc.allows('https://content.example', 'customer')).toBe(false);
    expect(await svc.allows('https://nobody.example', 'content')).toBe(false);
    const list = await api('/api/admin/cors-origins');
    expect(list.body.data.map((o: any) => o.origin)).toEqual(['https://content.example']);
  });

  it('public password reset accepts an origin allowed with customer scope, refuses others', async () => {
    await api('/api/admin/cors-origins', { method: 'POST', body: { origin: 'https://app.example', allowCustomer: true } });
    const reset = (origin: string) =>
      fetch(`${t.url}/api/customer/auth/password-reset`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: 'nobody@x.com' }),
      });
    const ok = await reset('https://app.example');
    expect(ok.status).toBe(202);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect((await reset('https://content.example')).status).toBe(403);
    expect((await reset('https://evil.example')).status).toBe(403);
  });
});
