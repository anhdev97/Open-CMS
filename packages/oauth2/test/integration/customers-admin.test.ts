import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomerService } from '../../src/customers/customer.service';
import { sha256 } from '../../src/security/crypto';
import { FixedOtpGenerator } from '../../src/otp/otp.types';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import { customerLogin } from '../support/customer';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';

describe('admin customers API', () => {
  let t: TestApp;
  let admin: string;
  let contenter: string;
  let customers: CustomerService;

  const api = async (path: string, o: { cookie?: string; method?: string; body?: unknown } = {}) => {
    const method = o.method ?? 'GET';
    const headers: Record<string, string> = { cookie: `oc_session=${o.cookie ?? admin}` };
    if (method !== 'GET') headers.origin = new URL(t.url).origin;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${t.url}${path}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined, redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
  };

  beforeAll(async () => {
    t = await createTestApp(
      {},
      {
        auth: {
          storefront: { enabled: true, otp: { perIpPerHour: 1000, perIdentifierPerHour: 1000, resendSec: 1 } },
          rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } },
        },
        otp: {
          generator: new FixedOtpGenerator('123456'),
          senders: { sms: { send: async () => {} }, email: { send: async () => {} } },
        },
      },
    );
    const users = t.app.get(UserService);
    await users.create({ email: 'admin@x.com', name: 'Admin', password: PW });
    const gid = (await t.db.selectFrom('auth_groups').select('id').where('key', '=', 'contenter').executeTakeFirstOrThrow()).id;
    await users.create({ email: 'content@x.com', name: 'C', password: PW, groupIds: [gid] });
    admin = (await loginAs(t, 'admin@x.com', PW)).sessionCookie!;
    contenter = (await loginAs(t, 'content@x.com', PW)).sessionCookie!;
    customers = t.app.get(CustomerService);
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('lists with search by phone (local spelling), email and name; never exposes passwordHash', async () => {
    const p = await customers.createWithIdentifier({ kind: 'phone', value: '+84912345678', name: 'Lan Nguyen' }, true);
    const e = await customers.createWithIdentifier({ kind: 'email', value: 'zed@shop.com', name: 'Zed' }, true);
    await customers.setPassword(e.id, 'x-hash');
    const byPhone = await api('/api/admin/customers?q=0912');
    expect(byPhone.status).toBe(200);
    expect(byPhone.headers.get('cache-control')).toBe('no-store');
    expect(byPhone.body.data.map((c: any) => c.id)).toEqual([p.id]);
    expect(byPhone.body.meta).toEqual({ total: 1, limit: 50, offset: 0 });
    expect((await api('/api/admin/customers?q=%2B84912')).body.data.map((c: any) => c.id)).toEqual([p.id]);
    expect((await api('/api/admin/customers?q=ZED@')).body.data.map((c: any) => c.id)).toEqual([e.id]);
    expect((await api('/api/admin/customers?q=lan')).body.data.map((c: any) => c.id)).toEqual([p.id]);
    const all = await api('/api/admin/customers?limit=1&offset=1');
    expect(all.body.meta).toEqual({ total: 2, limit: 1, offset: 1 });
    expect(all.body.data).toHaveLength(1);
    const full = await api('/api/admin/customers');
    expect(full.body.data.find((c: any) => c.id === e.id)).toMatchObject({ hasPassword: true, status: 'active' });
    expect(JSON.stringify(full.body)).not.toMatch(/passwordHash|password_hash|x-hash/);
    expect((await api('/api/admin/customers?limit=0')).status).toBe(422);
  });

  it('GET one: 200 / 404', async () => {
    const c = await customers.createWithIdentifier({ kind: 'email', value: 'one@shop.com' }, true);
    const r = await api(`/api/admin/customers/${c.id}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: c.id, identifiers: [{ kind: 'email', value: 'one@shop.com' }] });
    expect((await api('/api/admin/customers/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api('/api/admin/customers/nope')).status).toBe(404);
  });

  it('a user without customers.read / customers.manage is forbidden; anonymous is 401', async () => {
    const c = await customers.createWithIdentifier({ kind: 'email', value: 'perm@shop.com' }, true);
    expect((await api('/api/admin/customers', { cookie: contenter })).status).toBe(403);
    expect((await api(`/api/admin/customers/${c.id}`, { cookie: contenter })).status).toBe(403);
    expect((await api(`/api/admin/customers/${c.id}`, { cookie: contenter, method: 'PATCH', body: { name: 'x' } })).status).toBe(403);
    expect((await fetch(`${t.url}/api/admin/customers`)).status).toBe(401);
  });

  it('PATCH name/status validates, audits customer.update with actor_id', async () => {
    const c = await customers.createWithIdentifier({ kind: 'email', value: 'patch@shop.com', name: 'Old' }, true);
    expect((await api(`/api/admin/customers/${c.id}`, { method: 'PATCH', body: {} })).status).toBe(422);
    expect((await api(`/api/admin/customers/${c.id}`, { method: 'PATCH', body: { status: 'weird' } })).status).toBe(422);
    // Name length: 200 like the account / interaction routes.
    expect((await api(`/api/admin/customers/${c.id}`, { method: 'PATCH', body: { name: 'n'.repeat(201) } })).status).toBe(422);
    expect((await api(`/api/admin/customers/${c.id}`, { method: 'PATCH', body: { name: 'n'.repeat(200) } })).status).toBe(200);
    expect((await api('/api/admin/customers/00000000-0000-4000-8000-000000000000', { method: 'PATCH', body: { name: 'x' } })).status).toBe(404);
    const r = await api(`/api/admin/customers/${c.id}`, { method: 'PATCH', body: { name: ' New ' } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: c.id, name: 'New', status: 'active' });
    expect(JSON.stringify(r.body)).not.toMatch(/passwordHash/);
    const cleared = await api(`/api/admin/customers/${c.id}`, { method: 'PATCH', body: { name: null } });
    expect(cleared.body.name).toBeNull();
    const adminRow = await t.db.selectFrom('auth_users').select('id').where('email', '=', 'admin@x.com').executeTakeFirstOrThrow();
    const ev = await t.db.selectFrom('auth_audit_events').selectAll().where('type', '=', 'customer.update').execute();
    expect(ev.length).toBeGreaterThanOrEqual(2);
    expect(ev.every((x) => x.actor_id === adminRow.id)).toBe(true);
    expect(JSON.stringify(ev[0]!.meta)).toContain(c.id);
  });

  it('disabling ends the customer session; re-enabling does not restore it', async () => {
    const r = await customerLogin(t, 'victim@shop.com');
    const me = async () =>
      (
        await fetch(`${t.url}/api/customer/account`, {
          method: 'PATCH',
          headers: { cookie: `oc_customer=${r.sessionCookie}`, 'content-type': 'application/json', origin: t.url },
          body: JSON.stringify({ name: 'Me' }),
        })
      ).status;
    expect(await me()).toBe(200);
    const row = await t.db.selectFrom('auth_customer_identifiers').select('customer_id').where('value', '=', 'victim@shop.com').executeTakeFirstOrThrow();
    const off = await api(`/api/admin/customers/${row.customer_id}`, { method: 'PATCH', body: { status: 'disabled' } });
    expect(off.status).toBe(200);
    expect(off.body.status).toBe('disabled');
    expect(await me()).toBe(401);
    expect(await t.db.selectFrom('auth_customer_sessions').select('id_hash').where('id_hash', '=', sha256(r.sessionCookie!)).execute()).toHaveLength(0);
    await api(`/api/admin/customers/${row.customer_id}`, { method: 'PATCH', body: { status: 'active' } });
    expect(await me()).toBe(401);
  });
});
