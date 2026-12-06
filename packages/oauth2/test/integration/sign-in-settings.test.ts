import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { CustomerService } from '../../src/customers/customer.service';
import { SignInSettingsService } from '../../src/customers/sign-in-settings.service';
import { ConsoleOtpSender } from '../../src/otp/otp.types';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';
const auth = { rateLimit: { loginPerEmail: { limit: 1000 }, loginPerIp: { limit: 1000 } } };
const ALL_ON = { enabled: true, otp: true, password: true };
const DEFAULTS = { email: ALL_ON, phone: ALL_ON };

const call = async (t: TestApp, path: string, o: { cookie?: string; method?: string; body?: unknown } = {}) => {
  const method = o.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = `oc_session=${o.cookie}`;
  if (method !== 'GET') headers.origin = new URL(t.url).origin;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${t.url}${path}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined, redirect: 'manual' });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
};

describe('customer sign-in methods settings', () => {
  let t: TestApp;
  let cookie: string;
  let svc: SignInSettingsService;
  const admin = (path: string, o: { method?: string; body?: unknown } = {}) => call(t, path, { cookie, ...o });

  beforeAll(async () => {
    t = await createTestApp({}, { auth: { ...auth, storefront: { enabled: true } } });
    await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: PW });
    cookie = (await loginAs(t, 'admin@x.com', PW)).sessionCookie!;
    svc = t.app.get(SignInSettingsService);
  }, 60_000);
  afterAll(() => t.close());

  it('defaults on an empty table; public methods answer is anonymous and no-store', async () => {
    expect(await t.db.selectFrom('auth_customer_settings').selectAll().execute()).toEqual([]);
    const g = await admin('/api/admin/customer-auth/settings');
    expect(g.status).toBe(200);
    expect(g.body).toEqual({ methods: DEFAULTS });
    const pub = await call(t, '/api/customer/auth/methods');
    expect(pub.status).toBe(200);
    expect(pub.headers.get('cache-control')).toBe('no-store');
    expect(pub.body).toEqual({ email: { otp: true, password: true }, phone: { otp: true, password: true } });
  });

  it('PUT with every method off -> 422 no_sign_in_method', async () => {
    const off = { enabled: false, otp: false, password: false };
    for (const methods of [
      { email: off, phone: off },
      { email: { enabled: true, otp: false, password: false }, phone: off },
    ]) {
      const r = await admin('/api/admin/customer-auth/settings', { method: 'PUT', body: { methods } });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('no_sign_in_method');
    }
    expect((await admin('/api/admin/customer-auth/settings', { method: 'PUT', body: { methods: { email: ALL_ON } } })).status).toBe(422);
  });

  it('kind off: request 422 identifier_kind_disabled, methods omits it; method off -> method_disabled; audited', async () => {
    const methods = { email: ALL_ON, phone: { enabled: false, otp: true, password: true } };
    const r = await admin('/api/admin/customer-auth/settings', { method: 'PUT', body: { methods } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ methods });
    expect((await admin('/api/admin/customer-auth/settings')).body).toEqual({ methods });
    expect((await call(t, '/api/customer/auth/methods')).body).toEqual({ email: { otp: true, password: true }, phone: null });
    await expect(svc.assertAllowed('phone', 'otp')).rejects.toMatchObject({ code: 'identifier_kind_disabled', status: 422 });
    await svc.assertAllowed('email', 'otp');

    await admin('/api/admin/customer-auth/settings', { method: 'PUT', body: { methods: { email: { enabled: true, otp: false, password: true }, phone: methods.phone } } });
    await expect(svc.assertAllowed('email', 'otp')).rejects.toMatchObject({ code: 'method_disabled', status: 422 });
    await svc.assertAllowed('email', 'password');
    expect((await call(t, '/api/customer/auth/methods')).body.email).toEqual({ otp: false, password: true });

    const ev = await t.db.selectFrom('auth_audit_events').select('meta').where('type', '=', 'customer_auth.settings_update').orderBy('at').execute();
    expect(ev.length).toBe(2);
    expect(ev[0]!.meta).toMatchObject({ before: DEFAULTS, after: methods });
    await admin('/api/admin/customer-auth/settings', { method: 'PUT', body: { methods: DEFAULTS } });
  });

  it('preview counts an active phone-only customer when phone is turned off', async () => {
    const customers = t.app.get(CustomerService);
    const before = (await admin('/api/admin/customer-auth/settings/preview', { method: 'POST', body: { methods: DEFAULTS } })).body.affectedCustomers;
    const phoneOnly = await customers.createWithIdentifier({ kind: 'phone', value: '+84911111111' }, true);
    await customers.createWithIdentifier({ kind: 'email', value: 'mail-only@x.com' }, true);
    const methods = { email: ALL_ON, phone: { enabled: false, otp: true, password: true } };
    const r = await admin('/api/admin/customer-auth/settings/preview', { method: 'POST', body: { methods } });
    expect(r.status).toBe(200);
    expect(r.body.affectedCustomers).toBe(before + 1);
    expect(await svc.affectedCustomers(methods)).toBe(before + 1);
    await customers.setStatus(phoneOnly.id, 'disabled');
    expect(await svc.affectedCustomers(methods)).toBe(before);
    // preview saves nothing
    expect((await admin('/api/admin/customer-auth/settings')).body.methods).toEqual(DEFAULTS);
  });

  it('preview with OTP off for both kinds, password on: counts active customers without a password', async () => {
    const customers = t.app.get(CustomerService);
    const methods = { email: { enabled: true, otp: false, password: true }, phone: { enabled: true, otp: false, password: true } };
    const before = await svc.affectedCustomers(methods);
    await customers.createWithIdentifier({ kind: 'email', value: 'nopw@x.com' }, true);
    const withPw = await customers.createWithIdentifier({ kind: 'email', value: 'haspw@x.com' }, true);
    await customers.setPassword(withPw.id, 'scrypt$dummy');
    const unverified = await customers.createWithIdentifier({ kind: 'phone', value: '+84922222222' }, false);
    await customers.setPassword(unverified.id, 'scrypt$dummy');
    // nopw (no password) and unverified (password but no verified identifier) are stranded; haspw is not.
    expect(await svc.affectedCustomers(methods)).toBe(before + 2);
    const r = await admin('/api/admin/customer-auth/settings/preview', { method: 'POST', body: { methods } });
    expect(r.body.affectedCustomers).toBe(before + 2);
    // all customers: every active one without a password and a verified identifier is counted
    const active = await t.db.selectFrom('auth_customers').select(['id', 'password_hash']).where('status', '=', 'active').execute();
    const covered = await t.db
      .selectFrom('auth_customers as c')
      .innerJoin('auth_customer_identifiers as i', 'i.customer_id', 'c.id')
      .select('c.id')
      .distinct()
      .where('c.status', '=', 'active')
      .where('c.password_hash', 'is not', null)
      .where('i.verified_at', 'is not', null)
      .execute();
    expect(await svc.affectedCustomers(methods)).toBe(active.length - covered.length);
  });

  it('missing permission -> 403; unauthenticated admin routes -> 401', async () => {
    const gid = (
      await t.db.insertInto('auth_groups').values({ key: 'no-cust', name: 'no-cust', roles: ['content.read'] }).returning('id').executeTakeFirstOrThrow()
    ).id;
    await t.app.get(UserService).create({ email: 'plain@x.com', name: 'P', password: PW, groupIds: [gid] });
    const c = (await loginAs(t, 'plain@x.com', PW)).sessionCookie!;
    for (const [path, method] of [
      ['/api/admin/customer-auth/settings', 'GET'],
      ['/api/admin/customer-auth/settings', 'PUT'],
      ['/api/admin/customer-auth/settings/preview', 'POST'],
    ] as const) {
      const r = await call(t, path, { cookie: c, method, body: method === 'GET' ? undefined : { methods: DEFAULTS } });
      expect(r.status, path).toBe(403);
    }
    expect((await call(t, '/api/admin/customer-auth/settings')).status).toBe(401);
  });

  it('cache: 30 s per instance, refreshed on own write', async () => {
    const other = new SignInSettingsService(t.db, { generator: undefined, senders: {} }, {} as NodeJS.ProcessEnv, t.app.get(AuditService));
    expect((await other.get()).phone.enabled).toBe(true);
    await t.db.updateTable('auth_customer_settings').set({ methods: JSON.stringify({ email: ALL_ON, phone: { ...ALL_ON, enabled: false } }) }).execute();
    expect((await other.get()).phone.enabled).toBe(true); // still cached
    expect((await svc.get()).phone.enabled).toBe(true); // svc cached its own write too
    await t.db.updateTable('auth_customer_settings').set({ methods: JSON.stringify(DEFAULTS) }).execute();
  });
});

describe('sign-in settings in production', () => {
  let t: TestApp;
  let cookie: string;
  beforeAll(async () => {
    t = await createTestApp(
      { NODE_ENV: 'production', OPENCLOUDCMS_PUBLIC_URL: 'https://cms.example.com' },
      { auth, otp: { senders: { sms: new ConsoleOtpSender(), email: { send: async () => {} } } } },
    );
    await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: PW });
    cookie = (await loginAs(t, 'admin@x.com', PW)).sessionCookie!;
  }, 60_000);
  afterAll(() => t.close());

  it('enabling phone with a console sms sender -> 409 otp_sender_missing; email (real sender) is fine', async () => {
    const put = (methods: unknown) =>
      fetch(`${t.baseUrl}/api/admin/customer-auth/settings`, {
        method: 'PUT',
        headers: { cookie: `oc_session=${cookie}`, origin: 'https://cms.example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ methods }),
      }).then(async (r) => ({ status: r.status, body: await r.json() as any }));
    const off = { enabled: false, otp: false, password: false };
    const bad = await put({ email: ALL_ON, phone: ALL_ON });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('otp_sender_missing');
    expect((await put({ email: ALL_ON, phone: off })).status).toBe(200);
  });
});
