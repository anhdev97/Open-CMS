import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FixedOtpGenerator } from '@opencloudcms/oauth2';
import { coreMigrations } from '@opencloudcms/db';
import { defineContentType, f } from '@opencloudcms/schema';
import { customerLogin } from '../../../oauth2/test/support/customer';
import { loginAs } from '../../../oauth2/test/support/login';
import { ContentRegistry } from '../../src/registry.service';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';
const ADMIN = '/api/admin/content/opencloudcmsPage';
const PUBLIC = '/api/content/opencloudcmsPage';
const body = (text: string) => ({ format: 'puck', formatVersion: 1, data: { root: {}, content: [{ type: 'Heading', props: { id: 'h', text } }] } });
const BODY = body('Secret account body');

const productDef = defineContentType({
  id: 'ct_paprod',
  apiId: 'paProduct',
  displayName: 'Product',
  fields: { name: f.text({ id: 'fld_paname' }), slug: f.slug({ id: 'fld_paslug', pattern: '{name}' }) },
  detailPage: { path: '/pa-products/{slug}', slugField: 'slug' },
} as any);

/** `Vary` keeps the CORS `Origin` and adds `Cookie, Authorization` (each once). */
function expectVary(h: Headers): void {
  const parts = (h.get('vary') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  expect(parts.sort()).toEqual(['authorization', 'cookie', 'origin']);
}

/** Page access (page-actions goal 10): `customer` pages are served whole only to a valid customer session. */
describe('page Access', () => {
  let t: CoreTestApp;
  let adminCookie = '';
  let customerCookie = '';
  let accountId = '';
  let publicId = '';
  let templateId = '';

  const admin = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${t.baseUrl}${path}`, {
      method,
      headers: { cookie: adminCookie, origin: t.url, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${t.baseUrl}${path}`, { headers });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
  };
  const published = async (apiId: string, body: Record<string, unknown>) => {
    const c = await admin('POST', `/api/admin/content/${apiId}`, body);
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const id = c.body.data.documentId as string;
    const p = await admin('POST', `/api/admin/content/${apiId}/${id}/publish`);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    return id;
  };
  const byPath = (path: string, headers: Record<string, string> = {}) => get(`${PUBLIC}/by-path?path=${encodeURIComponent(path)}`, headers);

  beforeAll(async () => {
    t = await createCoreTestApp({
      auth: {
        storefront: { enabled: true, otp: { perIpPerHour: 1000, perIdentifierPerHour: 1000, resendSec: 1 } },
        rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } },
      } as any,
      otp: { generator: new FixedOtpGenerator('123456'), senders: { sms: { send: async () => {} }, email: { send: async () => {} } } },
      locales: ['en-US', 'vi-VN'],
    });
    const setup = await fetch(`${t.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    adminCookie = `oc_session=${(await loginAs(t, 'admin@example.com', PW)).sessionCookie}`;
    expect((await admin('POST', '/api/admin/content-types', { definition: productDef })).status).toBe(200);
    // The Builder creates the tables; `detailPage` comes from code.
    t.app.get(ContentRegistry).reload([productDef]);

    accountId = await published('opencloudcmsPage', { title: 'My account', path: '/account', access: 'customer', content: BODY, seo: { title: 'Account SEO' } });
    publicId = await published('opencloudcmsPage', { title: 'About', path: '/about', content: body('Public about body') });
    templateId = await published('opencloudcmsPage', { kind: 'detail', detailApiId: 'paProduct', title: 'Product template', access: 'customer', content: BODY });
    await published('paProduct', { name: 'Shirt' });

    const login = await customerLogin(t, 'shopper@example.com', { name: 'Shopper' });
    expect(login.sessionCookie).toBeTruthy();
    customerCookie = `oc_customer=${login.sessionCookie}`;
  }, 120_000);
  afterAll(async () => {
    await t?.close();
  });

  it('access defaults to public and is stored shared (not per locale)', async () => {
    const r = await admin('GET', `${ADMIN}/${publicId}`);
    expect(r.body.data.access).toBe('public');
    const vi = await admin('PATCH', `${ADMIN}/${accountId}?locale=vi-VN`, { title: 'Tài khoản', path: '/tai-khoan' });
    expect(vi.status, JSON.stringify(vi.body)).toBe(200);
    expect(vi.body.data.access).toBe('customer');
  });

  it('anonymous by-path of a customer page → 200 { access: "customer" }, no content, no-store, Vary: Cookie', async () => {
    const r = await byPath('/account');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ access: 'customer' });
    expect(r.text).not.toContain('Secret account body');
    expect(r.text).not.toContain('My account');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expectVary(r.headers);
    // No credential sent: no customer lookup, so no cookie-clearing Set-Cookie either.
    expect(r.headers.get('set-cookie')).toBeNull();
  });

  it('with a valid customer cookie the page comes back whole (no-store, Vary: Cookie)', async () => {
    const r = await byPath('/account', { cookie: customerCookie });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ documentId: accountId, title: 'My account', access: 'customer' });
    expect(JSON.stringify(r.body.data.content)).toContain('Secret account body');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expectVary(r.headers);
  });

  it('an admin session alone never counts as a customer', async () => {
    const r = await byPath('/account', { cookie: adminCookie });
    expect(r.body).toEqual({ access: 'customer' });
    expect(r.headers.get('set-cookie')).toBeNull();
  });

  it('an unknown / expired customer cookie or a bad bearer token is gated, not an error', async () => {
    expect((await byPath('/account', { cookie: 'oc_customer=nope' })).body).toEqual({ access: 'customer' });
    const bearer = await byPath('/account', { authorization: 'Bearer nope' });
    expect(bearer.status).toBe(200);
    expect(bearer.body).toEqual({ access: 'customer' });
    expect(bearer.headers.get('www-authenticate')).toBeNull();
  });

  it('public pages keep their answer and headers (no customer lookup)', async () => {
    const r = await byPath('/about');
    expect(r.status).toBe(200);
    expect(r.body.data.documentId).toBe(publicId);
    expect(r.headers.get('cache-control')).not.toBe('no-store');
  });

  it('a customer detail template is gated too, without its route entry', async () => {
    const anon = await byPath('/pa-products/shirt');
    expect(anon.status).toBe(200);
    expect(anon.body).toEqual({ access: 'customer' });
    expect(anon.text).not.toContain('Shirt');
    const ok = await byPath('/pa-products/shirt', { cookie: customerCookie });
    expect(ok.body.data.documentId).toBe(templateId);
    expect(ok.body.routeEntry.name).toBe('Shirt');
  });

  it('the list endpoint for pages omits customer pages\' content (with or without a session)', async () => {
    for (const headers of [{}, { cookie: customerCookie }]) {
      const r = await get(`${PUBLIC}?limit=100`, headers);
      expect(r.status).toBe(200);
      const account = r.body.data.find((d: any) => d.documentId === accountId);
      expect(account).toBeDefined();
      expect(account.access).toBe('customer');
      expect(account).not.toHaveProperty('content');
      expect(account).not.toHaveProperty('seo');
      expect(account).not.toHaveProperty('title');
      expect(account).toMatchObject({ documentId: accountId, path: '/account', kind: 'page', locale: 'en-US' });
      expect(r.text).not.toContain('My account');
      expect(r.text).not.toContain('Secret account body');
      expect(r.text).not.toContain('Account SEO');
      const about = r.body.data.find((d: any) => d.documentId === publicId);
      expect(JSON.stringify(about.content)).toContain('Public about body');
    }
  });

  it('anonymous page lists refuse filter/sort keys outside the listed keys (no title probing)', async () => {
    for (const q of ['filter[title]=My%20account', 'filter[title][in]=My%20account,x', 'filter[content]=x', 'filter[seo]=x', 'sort=title', 'sort=title:desc']) {
      const r = await get(`${PUBLIC}?${q}`);
      expect(r.status, `${q}: ${r.text}`).toBe(422);
      expect(r.body.error.code, q).toBe('invalid_query');
      expect(r.text).not.toContain('My account');
    }
    const bad = await get(`${PUBLIC}?filter[title]=My%20account`, { cookie: 'oc_customer=nope' });
    expect(bad.status).toBe(422);
  });

  it('page lists accept the listed keys anonymously; a customer session is not refused', async () => {
    const ok = await get(`${PUBLIC}?filter[path]=/account&sort=updatedAt:desc`);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.data.map((d: any) => d.documentId)).toEqual([accountId]);
    const plain = await get(`${PUBLIC}?limit=5`);
    expect(plain.status).toBe(200);
    expect(plain.headers.get('cache-control')).not.toBe('no-store');
    // With a session the key is not refused here (the title column is simply not indexed: the usual 400).
    const titled = await get(`${PUBLIC}?filter[title]=About`, { cookie: customerCookie });
    expect(titled.body?.error?.code, titled.text).not.toBe('invalid_query');
    expectVary(titled.headers);
    expect(titled.headers.get('cache-control')).toBe('no-store');
  });

  it('other content types are not restricted', async () => {
    const r = await get(`/api/content/paProduct?filter[name]=Shirt&sort=name`);
    expect(r.body?.error?.code, r.text).not.toBe('invalid_query');
  });

  it('by-id of a customer page: no content without a session, whole with one', async () => {
    const anon = await get(`${PUBLIC}/${accountId}`);
    expect(anon.status).toBe(200);
    expect(anon.text).not.toContain('Secret account body');
    expect(anon.body.data).not.toHaveProperty('content');
    expect(anon.body.data).not.toHaveProperty('title');
    expect(anon.body.data).toMatchObject({ documentId: accountId, path: '/account', access: 'customer' });
    expect(anon.text).not.toContain('My account');
    expect(anon.headers.get('cache-control')).toBe('no-store');
    expectVary(anon.headers);
    expect(anon.headers.get('set-cookie')).toBeNull();
    const ok = await get(`${PUBLIC}/${accountId}`, { cookie: customerCookie });
    expect(JSON.stringify(ok.body.data.content)).toContain('Secret account body');
  });

  it('access must be public or customer', async () => {
    const r = await admin('POST', `${ADMIN}`, { title: 'X', path: '/x-access', access: 'members' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('invalid_access');
  });

  it('a base page with access customer → 422 base_page_access (create, update)', async () => {
    const create = await admin('POST', ADMIN, { kind: 'base', title: 'Base', access: 'customer' });
    expect(create.status).toBe(422);
    expect(create.body.error.code).toBe('base_page_access');
    const base = await admin('POST', ADMIN, { kind: 'base', title: 'Base' });
    expect(base.status, JSON.stringify(base.body)).toBe(201);
    expect(base.body.data.access).toBe('public');
    const upd = await admin('PATCH', `${ADMIN}/${base.body.data.documentId}`, { access: 'customer' });
    expect(upd.status).toBe(422);
    expect(upd.body.error.code).toBe('base_page_access');
  });

  it('a base page stored with access customer (written outside the API) cannot be published', async () => {
    const base = await admin('POST', ADMIN, {
      kind: 'base',
      title: 'Base 2',
      content: { format: 'puck', formatVersion: 1, data: { root: {}, content: [] } },
    });
    const id = base.body.data.documentId;
    await sql`update ct_opencloudcms_page set access = 'customer' where document_id = ${id}`.execute(t.db);
    const pub = await admin('POST', `${ADMIN}/${id}/publish`, { force: true });
    expect(pub.status).toBe(422);
    expect(pub.body.error.code).toBe('base_page_access');
  });

  it('0010_page_access: down unpublishes customer pages before dropping the column; up adds it back', async () => {
    const m = coreMigrations['0010_page_access'];
    await m.down!(t.db);
    const cols = await sql`select 1 from information_schema.columns where table_name = 'ct_opencloudcms_page' and column_name = 'access'`.execute(t.db);
    expect(cols.rows.length).toBe(0);
    // Pre-0010 code would serve the page to anyone: its published row is gone, the draft stays.
    const rows = await sql<{ status: string }>`select status from ct_opencloudcms_page where document_id = ${accountId}`.execute(t.db);
    expect(rows.rows.map((r) => r.status)).toEqual(['draft']);
    await m.up(t.db);
    expect((await admin('GET', `${ADMIN}/${publicId}`)).body.data.access).toBe('public');
  });
});
