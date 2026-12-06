import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loginAs } from '../../../oauth2/test/support/login';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';
const EMAIL = 'admin@example.com';
const ALLOWED = 'https://site.example.com';

describe('HTTP layer owned by core', () => {
  // oidc-provider warns at most once per process, so the spies must exist before the first login of this file.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const emit = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
  let t: CoreTestApp;
  let cookie: string;

  const call = (path: string, init: RequestInit = {}) => fetch(`${t.baseUrl}${path}`, init);
  const postJson = (path: string, body: string) =>
    call(path, { method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: t.url }, body });

  beforeAll(async () => {
    t = await createCoreTestApp({ cors: { origins: [ALLOWED] } });
    const setup = await call('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: EMAIL, name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    cookie = `oc_session=${(await loginAs(t, EMAIL, PW)).sessionCookie}`;
  }, 60_000);

  afterAll(async () => {
    warn.mockRestore();
    emit.mockRestore();
    await t?.close();
  });

  describe('body parsing', () => {
    it('parses a JSON body on an admin route (the parsed definition is validated)', async () => {
      const res = await postJson(
        '/api/admin/content-types',
        JSON.stringify({ definition: { id: 'x', apiId: 'Not Valid', fields: [] } }),
      );
      expect(res.status).toBe(400);
      const { error } = await res.json();
      expect(error.issues.length).toBeGreaterThan(0); // an unparsed body would give 'Body must be { definition }' without issues
    });

    it('parses an urlencoded body', async () => {
      const res = await call('/api/admin/content-types', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: t.url },
        body: 'unrelated=1',
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toContain('Body must be { definition }');
    });

    it('answers malformed JSON with 422 validation_failed', async () => {
      const res = await postJson('/api/admin/content-types/plan', '{"definition":');
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe('validation_failed');
    });

    it('answers a 2 MB JSON body with 413 payload_too_large', async () => {
      const res = await postJson('/api/admin/content-types/plan', JSON.stringify({ blob: 'x'.repeat(2 * 1024 * 1024) }));
      expect(res.status).toBe(413);
      expect((await res.json()).error.code).toBe('payload_too_large');
    });

    it('leaves /oauth2 to oidc-provider: login works and nothing warns about a parsed body', async () => {
      const login = await loginAs(t, EMAIL, PW);
      expect(login.sessionCookie).toBeTruthy();
      // Covers the beforeAll logins too: any login in this file would have triggered the one-time warning.
      const texts = [...warn.mock.calls, ...emit.mock.calls].map((c) => String(c[0]));
      expect(texts.filter((x) => /already parsed request body/i.test(x))).toEqual([]);
    });
  });

  describe('CORS for the delivery API', () => {
    // A route the public API serves (the core page type); unknown and private apiIds get no CORS (below).
    const PUBLIC = '/api/content/opencloudcmsPage';

    it('allows a configured origin on GET /api/content/*', async () => {
      const res = await call(PUBLIC, { headers: { origin: ALLOWED } });
      expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
      expect(res.headers.get('vary')).toMatch(/Origin/i);
      expect(res.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
      expect(res.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type');
      expect(res.headers.get('access-control-max-age')).toBe('600');
      expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    });

    it('answers a preflight with 204 and the headers', async () => {
      const res = await call(PUBLIC, { method: 'OPTIONS', headers: { origin: ALLOWED } });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED);
    });

    it('varies on Origin even without an Origin header', async () => {
      const res = await call(PUBLIC);
      expect(res.headers.get('vary')).toMatch(/Origin/i);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('adds nothing for an unknown origin (preflight still 204)', async () => {
      const get = await call(PUBLIC, { headers: { origin: 'https://evil.example.com' } });
      expect(get.headers.get('access-control-allow-origin')).toBeNull();
      const pre = await call(PUBLIC, { method: 'OPTIONS', headers: { origin: 'https://evil.example.com' } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('answers a preflight for an unknown apiId with the GET 404 and no CORS headers', async () => {
      const pre = await call('/api/content/x', { method: 'OPTIONS', headers: { origin: ALLOWED } });
      expect(pre.status).toBe(404);
      expect(await pre.json()).toEqual({ error: { code: 'not_found', message: 'Unknown content type "x"' } });
      expect(pre.headers.get('access-control-allow-origin')).toBeNull();
      const get = await call('/api/content/x', { headers: { origin: ALLOWED } });
      expect(get.status).toBe(404);
      expect(get.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('adds no CORS headers outside /api/content', async () => {
      const res = await call('/api/admin/content-types', { method: 'OPTIONS', headers: { origin: ALLOWED } });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    });
  });

  describe('CORS origins managed in the admin (oauth2 auth_cors_origins)', () => {
    const PUBLIC = '/api/content/opencloudcmsPage';
    const addOrigin = async (body: Record<string, unknown>) => {
      const res = await postJson('/api/admin/cors-origins', JSON.stringify(body));
      expect(res.status).toBe(201);
      return (await res.json()).data as { id: string };
    };
    const remove = (id: string) => call(`/api/admin/cors-origins/${id}`, { method: 'DELETE', headers: { cookie, origin: t.url } });

    it('/api/content honours a DB origin with content scope, not one with customer scope only', async () => {
      const content = await addOrigin({ origin: 'https://content.example', allowContent: true });
      const customer = await addOrigin({ origin: 'https://shop.example', allowCustomer: true });
      const get = await call(PUBLIC, { headers: { origin: 'https://content.example' } });
      expect(get.headers.get('access-control-allow-origin')).toBe('https://content.example');
      expect(get.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
      expect(get.headers.get('access-control-allow-credentials')).toBeNull();
      const pre = await call(PUBLIC, { method: 'OPTIONS', headers: { origin: 'https://shop.example' } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBeNull();
      // Config origins stay valid next to DB ones.
      expect((await call(PUBLIC, { headers: { origin: ALLOWED } })).headers.get('access-control-allow-origin')).toBe(ALLOWED);
      expect((await remove(content.id)).status).toBe(204);
      expect((await remove(customer.id)).status).toBe(204);
      // Immediately after the instance's own write.
      expect((await call(PUBLIC, { headers: { origin: 'https://content.example' } })).headers.get('access-control-allow-origin')).toBeNull();
    });

    it('lists the code-config origins read-only next to the stored ones', async () => {
      const res = await call('/api/admin/cors-origins', { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: [], config: [ALLOWED] });
    });

    it('/api/store/** gets the customer scope: preflight 204 with customer methods; others get no CORS', async () => {
      const shop = await addOrigin({ origin: 'https://store.example', allowCustomer: true });
      const content = await addOrigin({ origin: 'https://reader.example', allowContent: true });
      const pre = await call('/api/store/orders', {
        method: 'OPTIONS',
        headers: { origin: 'https://store.example', 'access-control-request-method': 'POST' },
      });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBe('https://store.example');
      expect(pre.headers.get('access-control-allow-methods')).toBe('GET, POST, PATCH, DELETE, OPTIONS');
      expect(pre.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type');
      expect(pre.headers.get('access-control-allow-credentials')).toBeNull();
      expect(pre.headers.get('vary')).toMatch(/Origin/i);
      for (const origin of ['https://reader.example', ALLOWED]) {
        const other = await call('/api/store/orders', { method: 'OPTIONS', headers: { origin } });
        expect(other.status).toBe(204);
        expect(other.headers.get('access-control-allow-origin')).toBeNull();
        expect(other.headers.get('vary')).toMatch(/Origin/i);
      }
      await remove(shop.id);
      await remove(content.id);
    });
  });
});
