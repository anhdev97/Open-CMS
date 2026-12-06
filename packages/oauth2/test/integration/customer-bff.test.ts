import 'reflect-metadata';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_SESSIONS } from '../../src/constants';
import type { SessionStore } from '../../src/bff/session.store';
import type { AuthHooks } from '../../src/customers/auth-hooks';
import { CustomerService } from '../../src/customers/customer.service';
import { FixedOtpGenerator } from '../../src/otp/otp.types';
import { PasswordService } from '../../src/security/password';
import { sha256 } from '../../src/security/crypto';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import { customerLogin, STOREFRONT } from '../support/customer';
import { CookieJar } from '../support/interaction';

const DAY = 86400;
const cookieLine = (lines: string[], name: string) => lines.find((l) => l.startsWith(`${name}=`));
const attrs = (line: string) => line.split(';').slice(1).map((a) => a.trim().toLowerCase());

describe('customer BFF (site in the same app)', () => {
  let t: TestApp;
  const hooks = {
    afterSignIn: vi.fn<NonNullable<AuthHooks['afterSignIn']>>(),
    afterSignOut: vi.fn<NonNullable<AuthHooks['afterSignOut']>>(),
  };

  beforeAll(async () => {
    t = await createTestApp(
      {},
      {
        auth: {
          storefront: { enabled: true, otp: { perIpPerHour: 1000, perIdentifierPerHour: 1000, resendSec: 1 } },
          rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } },
        },
        authHooks: [hooks],
        otp: {
          generator: new FixedOtpGenerator('123456'),
          senders: { sms: { send: async () => {} }, email: { send: async () => {} } },
        },
      },
    );
    // An admin exists, so admin routes answer 401 rather than setup_required.
    await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: 'correct horse battery' });
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(() => {
    hooks.afterSignIn.mockReset();
    hooks.afterSignOut.mockReset();
  });

  const rows = () => t.db.selectFrom('auth_customer_sessions').selectAll().execute();
  const me = (jar: CookieJar) => jar.fetch(`${t.url}/api/customer/auth/me`);
  const logout = (jar: CookieJar, origin: string | null = t.url) =>
    jar.fetch(`${t.url}/api/customer/auth/logout`, { method: 'POST', headers: origin ? { origin } : {} });
  // Each OTP sign-in waits out the resend interval of the identifier.
  const pause = () => new Promise((r) => setTimeout(r, 1100));

  it('GET /login → 302 to /oauth2/auth for the storefront client with prompt=login and an oc_customer_login cookie', async () => {
    const res = await fetch(`${t.url}/api/customer/auth/login?returnTo=/cart`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const loc = new URL(res.headers.get('location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe(`${t.url}/oauth2/auth`);
    const p = loc.searchParams;
    expect(p.get('client_id')).toBe(STOREFRONT);
    expect(p.get('redirect_uri')).toBe(`${t.url}/api/customer/auth/callback`);
    expect(p.get('scope')).toBe('openid profile email phone offline_access');
    expect(p.get('prompt')).toBe('login');
    expect(p.get('code_challenge_method')).toBe('S256');
    const line = cookieLine(res.headers.getSetCookie(), 'oc_customer_login')!;
    expect(line).toBeDefined();
    expect(attrs(line)).toEqual(expect.arrayContaining(['path=/api/customer/auth', 'max-age=600', 'httponly', 'samesite=lax']));
    expect(cookieLine(res.headers.getSetCookie(), 'oc_login')).toBeUndefined();
  });

  it('sign-in sets oc_customer (httpOnly, path=/, customer TTL), not oc_session; afterSignIn once with otp', async () => {
    const r = await customerLogin(t, '0912345678', { returnTo: '/cart?x=1' });
    expect(r.finalLocation).toBe('/cart?x=1');
    expect(r.sessionCookie).toBeDefined();
    const line = cookieLine(r.callbackSetCookies, 'oc_customer')!;
    expect(attrs(line)).toEqual(expect.arrayContaining(['path=/', 'httponly', 'samesite=lax', `max-age=${90 * DAY}`]));
    expect(cookieLine(r.callbackSetCookies, 'oc_session')).toBeUndefined();
    expect(attrs(cookieLine(r.callbackSetCookies, 'oc_customer_login')!)).toContain('max-age=0');

    const row = (await rows()).find((x) => x.id_hash === sha256(r.sessionCookie!))!;
    expect(row).toBeDefined();
    const customer = (await t.app.get(CustomerService).findById(row.customer_id))!;
    expect(customer.identifiers.map((i) => i.value)).toEqual(['+84912345678']);
    expect(new Date(row.absolute_expires_at).getTime() - Date.now()).toBeGreaterThan(89 * DAY * 1000);
    expect(row.access_token_enc).not.toBeNull();
    expect(row.refresh_token_enc).not.toBeNull();
    expect(await t.db.selectFrom('auth_sessions').selectAll().execute()).toEqual([]);

    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);
    const [c, ctx] = hooks.afterSignIn.mock.calls[0]!;
    expect(c.id).toBe(customer.id);
    expect(ctx).toMatchObject({ method: 'otp', clientId: STOREFRONT });
    expect(ctx.db).toBeDefined();
  });

  it('GET /me → { id, name, identifiers }, no-store', async () => {
    await pause();
    const r = await customerLogin(t, 'me@x.com', { name: 'Me' });
    const res = await me(r.cookies);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, any>;
    expect(Object.keys(body).sort()).toEqual(['id', 'identifiers', 'name']);
    expect(body.name).toBe('Me');
    expect(body.identifiers).toEqual([expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), kind: 'email', value: 'me@x.com', verified: true })]);
  });

  it('GET /me without or with an unknown oc_customer → 401 unauthenticated', async () => {
    const none = await fetch(`${t.url}/api/customer/auth/me`);
    expect(none.status).toBe(401);
    expect(((await none.json()) as any).error.code).toBe('unauthenticated');
    const bogus = await fetch(`${t.url}/api/customer/auth/me`, { headers: { cookie: 'oc_customer=nope' } });
    expect(bogus.status).toBe(401);
    expect(attrs(cookieLine(bogus.headers.getSetCookie(), 'oc_customer')!)).toContain('max-age=0');
  });

  it('GET /api/auth/me with only oc_customer → 401 (admin realm never accepts it)', async () => {
    await pause();
    const r = await customerLogin(t, '0912345678');
    const res = await fetch(`${t.url}/api/auth/me`, { headers: { cookie: `oc_customer=${r.sessionCookie}` } });
    expect(res.status).toBe(401);
    // An admin-guarded route too.
    const users = await fetch(`${t.url}/api/admin/users`, { headers: { cookie: `oc_customer=${r.sessionCookie}` } });
    expect(users.status).toBe(401);
  });

  it('sign-in with another spelling of the phone finds the same customer', async () => {
    await pause();
    const a = await customerLogin(t, '0912 345 678');
    const idA = ((await (await me(a.cookies)).json()) as any).id;
    await pause();
    const b = await customerLogin(t, '+84912345678');
    const idB = ((await (await me(b.cookies)).json()) as any).id;
    await pause();
    const c = await customerLogin(t, '84912345678');
    const idC = ((await (await me(c.cookies)).json()) as any).id;
    expect(idB).toBe(idA);
    expect(idC).toBe(idA);
    const n = await t.db.selectFrom('auth_customer_identifiers').select('id').where('value', '=', '+84912345678').execute();
    expect(n).toHaveLength(1);
  });

  it('password sign-in → afterSignIn method password', async () => {
    await pause();
    const first = await customerLogin(t, 'pw@x.com');
    const id = ((await (await me(first.cookies)).json()) as any).id;
    await t.app.get(CustomerService).setPassword(id, await t.app.get(PasswordService).hash('customer secret pw'));
    hooks.afterSignIn.mockReset();
    const r = await customerLogin(t, 'pw@x.com', { password: 'customer secret pw' });
    expect(r.sessionCookie).toBeDefined();
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignIn.mock.calls[0]![1]).toMatchObject({ method: 'password', clientId: STOREFRONT });
  });

  it('POST /logout: revokes, deletes the row, ends provider sessions, clears the cookie, afterSignOut once', async () => {
    await pause();
    const r = await customerLogin(t, 'out@x.com');
    const idHash = sha256(r.sessionCookie!);
    const store = t.app.get<SessionStore>(CUSTOMER_SESSIONS);
    const session = (await store.get(r.sessionCookie!))!;
    const customerId = session.userId;
    const providerSessions = () =>
      t.db
        .selectFrom('auth_oidc_payloads')
        .select('id')
        .where('kind', '=', 'Session')
        .where(sql<string>`payload->>'accountId'`, '=', customerId)
        .execute();
    expect(await providerSessions()).not.toHaveLength(0);
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);

    const res = await logout(r.cookies);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ redirectTo: '/' });
    expect(attrs(cookieLine(res.headers.getSetCookie(), 'oc_customer')!)).toEqual(expect.arrayContaining(['path=/', 'max-age=0']));
    expect((await rows()).find((x) => x.id_hash === idHash)).toBeUndefined();
    expect(await providerSessions()).toHaveLength(0);
    const rt = await t.db
      .selectFrom('auth_oidc_payloads')
      .select(['id', 'consumed_at'])
      .where('kind', '=', 'RefreshToken')
      .where('id', '=', session.refreshToken!)
      .executeTakeFirst();
    expect(rt === undefined || rt.consumed_at !== null).toBe(true);

    expect(hooks.afterSignOut).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignOut.mock.calls[0]![0].id).toBe(customerId);
    expect(hooks.afterSignOut.mock.calls[0]![1]).toMatchObject({ clientId: STOREFRONT });
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);

    expect((await me(r.cookies)).status).toBe(401);
    const again = await fetch(`${t.url}/api/customer/auth/logout`, {
      method: 'POST',
      headers: { origin: t.url, cookie: `oc_customer=${r.sessionCookie}` },
    });
    expect(again.status).toBe(401);
    expect(hooks.afterSignOut).toHaveBeenCalledTimes(1);
  });

  it('POST /logout from another origin → 403 origin_mismatch, session kept', async () => {
    await pause();
    const r = await customerLogin(t, 'origin@x.com');
    const res = await logout(r.cookies, 'https://evil.example');
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe('origin_mismatch');
    expect((await me(r.cookies)).status).toBe(200);
    expect(hooks.afterSignOut).not.toHaveBeenCalled();
  });

  it('a disabled customer → 401 on /me and the session row is gone', async () => {
    await pause();
    const r = await customerLogin(t, 'disabled@x.com');
    const id = ((await (await me(r.cookies)).json()) as any).id;
    await t.app.get(CustomerService).setStatus(id, 'disabled');
    expect((await me(r.cookies)).status).toBe(401);
    expect((await rows()).find((x) => x.id_hash === sha256(r.sessionCookie!))).toBeUndefined();
  });

  it('an idle-expired session → 401 on /me and the session row is deleted', async () => {
    await pause();
    const r = await customerLogin(t, 'idle@x.com');
    expect((await me(r.cookies)).status).toBe(200);
    const idHash = sha256(r.sessionCookie!);
    await t.db
      .updateTable('auth_customer_sessions')
      .set({ idle_expires_at: new Date(Date.now() - 1000) })
      .where('id_hash', '=', idHash)
      .execute();
    const res = await me(r.cookies);
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).error.code).toBe('unauthenticated');
    expect((await rows()).find((x) => x.id_hash === idHash)).toBeUndefined();
  });

  it('callback without the login cookie / with a wrong state → <loginPath>?error=invalid_state', async () => {
    const res = await fetch(`${t.url}/api/customer/auth/callback?code=x&state=y`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/account/login?error=invalid_state');
  });

  it('returnTo is limited to a local path', async () => {
    for (const bad of ['//evil.com', 'https://evil.com/', '/\\evil.com', 'cart']) {
      const res = await fetch(`${t.url}/api/customer/auth/login?returnTo=${encodeURIComponent(bad)}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      // The sealed state is opaque; the effective target is checked end to end below.
    }
    await pause();
    const r = await customerLogin(t, 'return@x.com', { returnTo: '//evil.com/x' });
    expect(r.finalLocation).toBe('/');
  });
});

describe('customer BFF with the storefront disabled', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('GET /api/customer/auth/methods answers 404', async () => {
    expect((await fetch(`${t.url}/api/customer/auth/methods`)).status).toBe(404);
  });

  it('login, me and logout answer 404', async () => {
    expect((await fetch(`${t.url}/api/customer/auth/login`, { redirect: 'manual' })).status).toBe(404);
    expect((await fetch(`${t.url}/api/customer/auth/me`)).status).toBe(404);
    expect((await fetch(`${t.url}/api/customer/auth/logout`, { method: 'POST', headers: { origin: t.url } })).status).toBe(404);
  });
});
