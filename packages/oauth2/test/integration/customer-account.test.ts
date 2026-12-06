import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionStore } from '../../src/bff/session.store';
import { CUSTOMER_SESSIONS, STOREFRONT_MOBILE_CLIENT_ID } from '../../src/constants';
import type { AuthHooks } from '../../src/customers/auth-hooks';
import { CustomerService } from '../../src/customers/customer.service';
import { normalizeIdentifier } from '../../src/customers/identifier';
import { SignInSettingsService, defaultSignInMethods } from '../../src/customers/sign-in-settings.service';
import { FixedOtpGenerator, type OtpMessage } from '../../src/otp/otp.types';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import {
  customerLogin,
  finishCustomerLogin,
  startCustomerInteraction,
  TestCustomerLoginController,
  tokenRequest,
  waitForOtp,
} from '../support/customer';
import { followToCode } from '../support/interaction';

const MOBILE_CB = 'com.mystore.app:/oauth/callback';
const NEW_PW = 'a brand new password';

describe('customer account routes', () => {
  let t: TestApp;
  let adminId: string;
  const sent: OtpMessage[] = [];
  const hooks = { afterPasswordChange: vi.fn<NonNullable<AuthHooks['afterPasswordChange']>>() };

  beforeAll(async () => {
    t = await createTestApp(
      {},
      {
        auth: {
          storefront: {
            enabled: true,
            mobile: { redirectUris: [MOBILE_CB] },
            otp: { perIpPerHour: 1000, perIdentifierPerHour: 1000, resendSec: 1 },
          },
          rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } },
        },
        controllers: [TestCustomerLoginController],
        authHooks: [hooks],
        otp: {
          generator: new FixedOtpGenerator('123456'),
          senders: {
            sms: { send: async (m) => void sent.push(m) },
            email: { send: async (m) => void sent.push(m) },
          },
        },
      },
    );
    adminId = (await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: 'correct horse battery' })).id;
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(() => {
    hooks.afterPasswordChange.mockReset();
    sent.length = 0;
  });

  const customers = () => t.app.get(CustomerService);
  const store = () => t.app.get<SessionStore>(CUSTOMER_SESSIONS);

  /** JSON call; cookie writes carry the site's Origin unless `origin: null`. */
  async function call(
    path: string,
    opts: { method?: string; body?: unknown; cookie?: string; bearer?: string; origin?: string | null } = {},
  ): Promise<{ status: number; headers: Headers; body: any }> {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.cookie) headers.cookie = `oc_customer=${opts.cookie}`;
    if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
    const origin = opts.origin === undefined ? t.url : opts.origin;
    if (origin) headers.origin = origin;
    const res = await fetch(`${t.url}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
  }

  async function signedIn(identifier: string): Promise<{ cookie: string; id: string }> {
    const r = await customerLogin(t, identifier);
    const id = normalizeIdentifier(identifier, 'VN')!;
    const c = await customers().findByIdentifier(id.kind, id.value);
    return { cookie: r.sessionCookie!, id: c!.id };
  }

  async function otpRows(identifier: string, purpose: 'reset' | 'verify') {
    const id = normalizeIdentifier(identifier, 'VN')!;
    return t.db
      .selectFrom('auth_customer_otps')
      .selectAll()
      .where('kind', '=', id.kind)
      .where('value', '=', id.value)
      .where('purpose', '=', purpose)
      .execute();
  }

  async function auditTypes(customerId: string): Promise<string[]> {
    const rows = await t.db
      .selectFrom('auth_audit_events')
      .select(['type', 'meta'])
      .orderBy('at')
      .execute();
    return rows.filter((r) => (r.meta as any)?.customerId === customerId).map((r) => r.type);
  }

  async function mobileAccessToken(customerId: string): Promise<{ access_token: string; refresh_token: string }> {
    const c = await startCustomerInteraction(t.url, { clientId: STOREFRONT_MOBILE_CLIENT_ID, redirectUri: MOBILE_CB });
    const resume = await finishCustomerLogin(t.url, c, customerId);
    const { code } = await followToCode(t.url, resume, c.cookies, MOBILE_CB);
    const res = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, {
      grant_type: 'authorization_code', code, redirect_uri: MOBILE_CB, code_verifier: c.verifier,
    });
    expect(res.status).toBe(200);
    return res.body as { access_token: string; refresh_token: string };
  }

  // --- password set / change --------------------------------------------------------------------------------------

  it('set (no current password) → 204; then password sign-in works; afterPasswordChange reason set; audited', async () => {
    const me = await signedIn('set@x.com');
    const res = await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(hooks.afterPasswordChange).toHaveBeenCalledTimes(1);
    expect(hooks.afterPasswordChange.mock.calls[0]![0]).toMatchObject({ id: me.id, hasPassword: true });
    expect(hooks.afterPasswordChange.mock.calls[0]![1]).toMatchObject({ reason: 'set' });
    expect(await auditTypes(me.id)).toContain('customer.password_set');

    const pw = await customerLogin(t, 'set@x.com', { password: NEW_PW });
    expect(pw.sessionCookie).toBeTruthy();
    // The session that set the password keeps working.
    expect((await call('/api/customer/auth/me', { cookie: me.cookie })).status).toBe(200);
  });

  it('change with wrong or missing current password → 401 invalid_credentials; right one → 204 reason change', async () => {
    const me = await signedIn('change@x.com');
    expect((await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } })).status).toBe(204);
    hooks.afterPasswordChange.mockReset();

    const wrong = await call('/api/customer/account/password', {
      method: 'POST', cookie: me.cookie, body: { currentPassword: 'not the password', newPassword: 'another new password' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('invalid_credentials');
    const missing = await call('/api/customer/account/password', {
      method: 'POST', cookie: me.cookie, body: { newPassword: 'another new password' },
    });
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('invalid_credentials');
    expect(hooks.afterPasswordChange).not.toHaveBeenCalled();

    const ok = await call('/api/customer/account/password', {
      method: 'POST', cookie: me.cookie, body: { currentPassword: NEW_PW, newPassword: 'another new password' },
    });
    expect(ok.status).toBe(204);
    expect(hooks.afterPasswordChange.mock.calls[0]![1]).toMatchObject({ reason: 'change' });
    expect(await auditTypes(me.id)).toContain('customer.password_changed');
    // This session survives its own change.
    expect((await call('/api/customer/auth/me', { cookie: me.cookie })).status).toBe(200);
    await expect(customerLogin(t, 'change@x.com', { password: NEW_PW })).rejects.toThrow(/401/);
    expect((await customerLogin(t, 'change@x.com', { password: 'another new password' })).sessionCookie).toBeTruthy();
  });

  it('change via cookie ends the customer\'s other sessions and grants, keeps the current one', async () => {
    const me = await signedIn('others@x.com');
    const other = await mobileAccessToken(me.id);
    expect((await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } })).status).toBe(204);
    // A first-time set ends nothing.
    expect((await call('/api/customer/auth/me', { bearer: other.access_token })).status).toBe(200);
    const changed = await call('/api/customer/account/password', {
      method: 'POST', cookie: me.cookie, body: { currentPassword: NEW_PW, newPassword: 'third password here' },
    });
    expect(changed.status).toBe(204);
    expect((await call('/api/customer/auth/me', { bearer: other.access_token })).status).toBe(401);
    expect((await call('/api/customer/auth/me', { cookie: me.cookie })).status).toBe(200);
  });

  it('change via bearer keeps the calling grant (access + refresh), revokes the other grants and BFF sessions', async () => {
    const me = await signedIn('bearer-change@x.com');
    const mine = await mobileAccessToken(me.id);
    const other = await mobileAccessToken(me.id);
    const set = await call('/api/customer/account/password', { method: 'POST', bearer: mine.access_token, origin: null, body: { newPassword: NEW_PW } });
    expect(set.status).toBe(204);
    const changed = await call('/api/customer/account/password', {
      method: 'POST', bearer: mine.access_token, origin: null, body: { currentPassword: NEW_PW, newPassword: 'third password here' },
    });
    expect(changed.status).toBe(204);
    expect((await call('/api/customer/auth/me', { bearer: mine.access_token })).status).toBe(200);
    const refreshMine = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: mine.refresh_token });
    expect(refreshMine.status).toBe(200);
    expect((await call('/api/customer/auth/me', { bearer: other.access_token })).status).toBe(401);
    const refreshOther = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: other.refresh_token });
    expect(refreshOther.status).toBe(400);
    expect((await call('/api/customer/auth/me', { cookie: me.cookie })).status).toBe(401);
  });

  it('new password shorter than admin password.minLength → 422 weak_password; unauthenticated → 401', async () => {
    const me = await signedIn('weak@x.com');
    const res = await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: 'short' } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('weak_password');
    expect((await call('/api/customer/account/password', { method: 'POST', body: { newPassword: NEW_PW } })).status).toBe(401);
    // Cookie write from a foreign Origin.
    expect(
      (await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, origin: 'https://evil.example', body: { newPassword: NEW_PW } })).status,
    ).toBe(403);
  });

  // --- password reset ---------------------------------------------------------------------------------------------

  it('reset flow: 202, code sent; confirm → 204 ends every session and grant; new password works; reason reset', async () => {
    const me = await signedIn('reset@x.com');
    await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });
    const mobile = await mobileAccessToken(me.id);
    expect((await call('/api/customer/auth/me', { bearer: mobile.access_token })).status).toBe(200);
    hooks.afterPasswordChange.mockReset();

    const req = await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: ' Reset@X.com ' } });
    expect(req.status).toBe(202);
    expect(req.headers.get('cache-control')).toBe('no-store');
    await waitForOtp(t.db, 'reset@x.com', 'VN', 3000, 'reset');
    await vi.waitFor(() => expect(sent.some((m) => m.purpose === 'reset' && m.to === 'reset@x.com')).toBe(true));

    const bad = await call('/api/customer/auth/password-reset/confirm', {
      method: 'POST', body: { identifier: 'reset@x.com', code: '000000', newPassword: 'reset password one' },
    });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('invalid_code');

    const ok = await call('/api/customer/auth/password-reset/confirm', {
      method: 'POST', body: { identifier: 'reset@x.com', code: '123456', newPassword: 'reset password one' },
    });
    expect(ok.status).toBe(204);
    // The old cookie and the mobile bearer are gone; the mobile refresh token fails.
    expect((await call('/api/customer/auth/me', { cookie: me.cookie })).status).toBe(401);
    expect((await call('/api/customer/auth/me', { bearer: mobile.access_token })).status).toBe(401);
    const refresh = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: mobile.refresh_token });
    expect(refresh.status).toBe(400);
    const rows = await t.db.selectFrom('auth_customer_sessions').select('id_hash').where('customer_id', '=', me.id).execute();
    expect(rows).toHaveLength(0);

    expect(hooks.afterPasswordChange).toHaveBeenCalledTimes(1);
    expect(hooks.afterPasswordChange.mock.calls[0]![1]).toMatchObject({ reason: 'reset' });
    expect(await auditTypes(me.id)).toContain('customer.password_reset');
    expect((await customerLogin(t, 'reset@x.com', { password: 'reset password one' })).sessionCookie).toBeTruthy();

    // The code is single-use.
    const again = await call('/api/customer/auth/password-reset/confirm', {
      method: 'POST', body: { identifier: 'reset@x.com', code: '123456', newPassword: 'reset password two' },
    });
    expect(again.status).toBe(401);
  });

  it('reset for an unknown identifier → 202, nothing stored or sent; confirm → invalid_code', async () => {
    const unknown = await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'nobody@x.com' } });
    expect(unknown.status).toBe(202);
    // A known identifier requested after it: once its code is stored, the unknown one's background job would have run.
    const me = await signedIn('known-reset@x.com');
    await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });
    const known = await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'known-reset@x.com' } });
    expect(known.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    await waitForOtp(t.db, 'known-reset@x.com', 'VN', 3000, 'reset');
    await new Promise((r) => setImmediate(r));
    expect(await otpRows('nobody@x.com', 'reset')).toHaveLength(0);
    expect(sent.some((m) => m.to === 'nobody@x.com')).toBe(false);

    const confirm = await call('/api/customer/auth/password-reset/confirm', {
      method: 'POST', body: { identifier: 'nobody@x.com', code: '123456', newPassword: NEW_PW },
    });
    expect(confirm.status).toBe(401);
    expect(confirm.body.error.code).toBe('invalid_code');
  });

  it('reset for a password-less or disabled customer → 202, nothing stored', async () => {
    await signedIn('nopw@x.com');
    const dis = await signedIn('disabled-reset@x.com');
    await call('/api/customer/account/password', { method: 'POST', cookie: dis.cookie, body: { newPassword: NEW_PW } });
    await customers().setStatus(dis.id, 'disabled');
    for (const identifier of ['nopw@x.com', 'disabled-reset@x.com']) {
      expect((await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier } })).status).toBe(202);
    }
    const me = await signedIn('marker-reset@x.com');
    await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });
    await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'marker-reset@x.com' } });
    await waitForOtp(t.db, 'marker-reset@x.com', 'VN', 3000, 'reset');
    await new Promise((r) => setImmediate(r));
    expect(await otpRows('nopw@x.com', 'reset')).toHaveLength(0);
    expect(await otpRows('disabled-reset@x.com', 'reset')).toHaveLength(0);
  });

  it('reset: invalid identifier → 422; disabled kind → 422 identifier_kind_disabled; password off → 422 method_disabled; foreign Origin → 403', async () => {
    const bad = await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'not an identifier' } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('invalid_identifier');
    const foreign = await call('/api/customer/auth/password-reset', { method: 'POST', origin: 'https://evil.example', body: { identifier: 'a@x.com' } });
    expect(foreign.status).toBe(403);
    // No Origin (a mobile app) is accepted.
    expect((await call('/api/customer/auth/password-reset', { method: 'POST', origin: null, body: { identifier: 'mobile@x.com' } })).status).toBe(202);

    const settings = t.app.get(SignInSettingsService);
    try {
      await settings.put({ ...defaultSignInMethods(), email: { enabled: false, otp: true, password: true } }, adminId);
      const off = await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'kind-off@x.com' } });
      expect(off.status).toBe(422);
      expect(off.body.error.code).toBe('identifier_kind_disabled');
      const offConfirm = await call('/api/customer/auth/password-reset/confirm', {
        method: 'POST', body: { identifier: 'kind-off@x.com', code: '123456', newPassword: NEW_PW },
      });
      expect(offConfirm.body.error.code).toBe('identifier_kind_disabled');
      await settings.put({ ...defaultSignInMethods(), email: { enabled: true, otp: true, password: false } }, adminId);
      const pwOff = await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'kind-off@x.com' } });
      expect(pwOff.status).toBe(422);
      expect(pwOff.body.error.code).toBe('method_disabled');
    } finally {
      await settings.put(defaultSignInMethods(), adminId);
    }
  });

  // --- PATCH account ------------------------------------------------------------------------------------------------

  it('PATCH account { name } → customer (cookie and bearer); invalid body → 422', async () => {
    const me = await signedIn('name@x.com');
    const res = await call('/api/customer/account', { method: 'PATCH', cookie: me.cookie, body: { name: '  Alice  ' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: me.id, name: 'Alice' });
    expect(res.body.identifiers[0]).toMatchObject({ kind: 'email', value: 'name@x.com', verified: true });
    expect(res.body).not.toHaveProperty('passwordHash');

    const mobile = await mobileAccessToken(me.id);
    const viaBearer = await call('/api/customer/account', { method: 'PATCH', bearer: mobile.access_token, origin: null, body: { name: 'Bob' } });
    expect(viaBearer.status).toBe(200);
    expect(viaBearer.body.name).toBe('Bob');
    expect((await call('/api/customer/account', { method: 'PATCH', cookie: me.cookie, body: { name: 42 } })).status).toBe(422);
  });

  // --- identifiers --------------------------------------------------------------------------------------------------

  it('add + verify a phone and an email; then password sign-in by the added email works', async () => {
    const me = await signedIn('0912000001');
    await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });

    const add = await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: 'Added@X.com' } });
    expect(add.status).toBe(202);
    await waitForOtp(t.db, 'added@x.com', 'VN', 3000, 'verify');
    // Nothing is added before the code is verified.
    expect((await customers().findById(me.id))!.identifiers).toHaveLength(1);

    const wrong = await call('/api/customer/account/identifiers/verify', {
      method: 'POST', cookie: me.cookie, body: { identifier: 'added@x.com', code: '000000' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('invalid_code');
    const ok = await call('/api/customer/account/identifiers/verify', {
      method: 'POST', cookie: me.cookie, body: { identifier: 'added@x.com', code: '123456' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.identifiers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'phone', value: '+84912000001', verified: true }),
        expect.objectContaining({ kind: 'email', value: 'added@x.com', verified: true }),
      ]),
    );
    expect((await customerLogin(t, 'added@x.com', { password: NEW_PW })).sessionCookie).toBeTruthy();
  });

  it('adding an identifier owned by another customer → same 202, no code; verify 123456 → invalid_code', async () => {
    await signedIn('owner@x.com');
    const me = await signedIn('thief@x.com');
    const add = await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: 'owner@x.com' } });
    expect(add.status).toBe(202);
    // A free identifier answers the same.
    const free = await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: 'free@x.com' } });
    expect(free.status).toBe(202);
    expect(free.body).toEqual(add.body);
    await waitForOtp(t.db, 'free@x.com', 'VN', 3000, 'verify');
    await new Promise((r) => setImmediate(r));
    expect(await otpRows('owner@x.com', 'verify')).toHaveLength(0);
    expect(sent.some((m) => m.to === 'owner@x.com' && m.purpose === 'verify')).toBe(false);

    const verify = await call('/api/customer/account/identifiers/verify', {
      method: 'POST', cookie: me.cookie, body: { identifier: 'owner@x.com', code: '123456' },
    });
    expect(verify.status).toBe(401);
    expect(verify.body.error.code).toBe('invalid_code');
    expect((await customers().findById(me.id))!.identifiers.map((i) => i.value)).toEqual(['thief@x.com']);
  });

  it('adding an identifier of a disabled kind → 422 identifier_kind_disabled; own identifier → 202, no code', async () => {
    const me = await signedIn('kinds@x.com');
    const settings = t.app.get(SignInSettingsService);
    try {
      await settings.put({ ...defaultSignInMethods(), phone: { enabled: false, otp: true, password: true } }, adminId);
      const off = await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: '0912000099' } });
      expect(off.status).toBe(422);
      expect(off.body.error.code).toBe('identifier_kind_disabled');
    } finally {
      await settings.put(defaultSignInMethods(), adminId);
    }
    const own = await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: 'kinds@x.com' } });
    expect(own.status).toBe(202);
  });

  it('DELETE identifier: removes one while another verified remains; the last verified → 409 last_identifier; foreign id → 404', async () => {
    const me = await signedIn('del@x.com');
    const other = await signedIn('del-other@x.com');
    await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: '0912000002' } });
    await waitForOtp(t.db, '0912000002', 'VN', 3000, 'verify');
    const added = await call('/api/customer/account/identifiers/verify', {
      method: 'POST', cookie: me.cookie, body: { identifier: '0912000002', code: '123456' },
    });
    expect(added.status).toBe(200);
    const [emailId, phoneId] = [
      added.body.identifiers.find((i: any) => i.kind === 'email').id,
      added.body.identifiers.find((i: any) => i.kind === 'phone').id,
    ];

    const otherId = (await customers().findById(other.id))!.identifiers[0]!.id;
    const foreign = await call(`/api/customer/account/identifiers/${otherId}`, { method: 'DELETE', cookie: me.cookie });
    expect(foreign.status).toBe(404);
    expect((await customers().findById(other.id))!.identifiers).toHaveLength(1);
    expect((await call('/api/customer/account/identifiers/not-a-uuid', { method: 'DELETE', cookie: me.cookie })).status).toBe(404);

    const del = await call(`/api/customer/account/identifiers/${emailId}`, { method: 'DELETE', cookie: me.cookie });
    expect(del.status).toBe(200);
    expect(del.body.identifiers.map((i: any) => i.id)).toEqual([phoneId]);
    const last = await call(`/api/customer/account/identifiers/${phoneId}`, { method: 'DELETE', cookie: me.cookie });
    expect(last.status).toBe(409);
    expect(last.body.error.code).toBe('last_identifier');
  });
  // --- uniform verify errors (no oracle for account / ownership existence) ----------------------------------------

  const expireCodes = (identifier: string, purpose: 'reset' | 'verify') => {
    const id = normalizeIdentifier(identifier, 'VN')!;
    return t.db
      .updateTable('auth_customer_otps')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('kind', '=', id.kind)
      .where('value', '=', id.value)
      .where('purpose', '=', purpose)
      .execute();
  };
  const shape = (r: { status: number; body: any }) => ({ status: r.status, body: r.body });

  it('reset confirm: expired code and exhausted attempts answer exactly like an unknown identifier', async () => {
    const me = await signedIn('uniform-reset@x.com');
    await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });
    const confirm = (identifier: string, code = '123456') =>
      call('/api/customer/auth/password-reset/confirm', { method: 'POST', body: { identifier, code, newPassword: 'reset password one' } });

    await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'uniform-reset@x.com' } });
    await waitForOtp(t.db, 'uniform-reset@x.com', 'VN', 3000, 'reset');
    await expireCodes('uniform-reset@x.com', 'reset');
    const expired = await confirm('uniform-reset@x.com');
    const unknown = await confirm('uniform-nobody@x.com');
    expect(shape(expired)).toEqual(shape(unknown));
    expect(expired.body.error.code).toBe('invalid_code');

    const me2 = await signedIn('uniform-reset2@x.com');
    await call('/api/customer/account/password', { method: 'POST', cookie: me2.cookie, body: { newPassword: NEW_PW } });
    await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'uniform-reset2@x.com' } });
    await waitForOtp(t.db, 'uniform-reset2@x.com', 'VN', 3000, 'reset');
    const known: unknown[] = [];
    const none: unknown[] = [];
    for (let i = 0; i < 5; i++) known.push(shape(await confirm('uniform-reset2@x.com', '000000')));
    known.push(shape(await confirm('uniform-reset2@x.com'))); // right code, attempts used up
    for (let i = 0; i < 5; i++) none.push(shape(await confirm('uniform-nobody@x.com', '000000')));
    none.push(shape(await confirm('uniform-nobody@x.com')));
    expect(known).toEqual(none);

    // The real reason is audited (customer.otp_failed), never customer.login_failed.
    const failed = await t.db.selectFrom('auth_audit_events').select(['type', 'meta']).where('type', 'in', ['customer.otp_failed', 'customer.login_failed']).execute();
    expect(failed.some((e) => e.type === 'customer.otp_failed' && (e.meta as any).purpose === 'reset' && (e.meta as any).reason === 'expired')).toBe(true);
    expect(failed.some((e) => e.type === 'customer.login_failed' && (e.meta as any).purpose === 'reset')).toBe(false);
  });

  it('identifier verify: expired code and exhausted attempts answer exactly like an identifier owned by another customer', async () => {
    await signedIn('uniform-owner@x.com');
    const me = await signedIn('uniform-adder@x.com');
    const verify = (identifier: string, code = '123456') =>
      call('/api/customer/account/identifiers/verify', { method: 'POST', cookie: me.cookie, body: { identifier, code } });
    const add = (identifier: string) => call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier } });

    await add('uniform-owner@x.com');
    await add('uniform-free@x.com');
    await waitForOtp(t.db, 'uniform-free@x.com', 'VN', 3000, 'verify');
    await expireCodes('uniform-free@x.com', 'verify');
    const expired = await verify('uniform-free@x.com');
    const owned = await verify('uniform-owner@x.com');
    expect(shape(expired)).toEqual(shape(owned));
    expect(expired.body.error.code).toBe('invalid_code');

    await add('uniform-free2@x.com');
    await waitForOtp(t.db, 'uniform-free2@x.com', 'VN', 3000, 'verify');
    const free: unknown[] = [];
    const taken: unknown[] = [];
    for (let i = 0; i < 5; i++) free.push(shape(await verify('uniform-free2@x.com', '000000')));
    free.push(shape(await verify('uniform-free2@x.com')));
    for (let i = 0; i < 5; i++) taken.push(shape(await verify('uniform-owner@x.com', '000000')));
    taken.push(shape(await verify('uniform-owner@x.com')));
    expect(free).toEqual(taken);
    const failed = await t.db.selectFrom('auth_audit_events').select(['type', 'meta']).where('type', '=', 'customer.login_failed').execute();
    expect(failed.some((e) => (e.meta as any).purpose === 'verify')).toBe(false);
  });

  it('reset confirm re-validates the new password against all of the customer\'s identifiers', async () => {
    const me = await signedIn('0912000003');
    await call('/api/customer/account/password', { method: 'POST', cookie: me.cookie, body: { newPassword: NEW_PW } });
    await call('/api/customer/account/identifiers', { method: 'POST', cookie: me.cookie, body: { identifier: 'revalidate@x.com' } });
    await waitForOtp(t.db, 'revalidate@x.com', 'VN', 3000, 'verify');
    expect((await call('/api/customer/account/identifiers/verify', {
      method: 'POST', cookie: me.cookie, body: { identifier: 'revalidate@x.com', code: '123456' },
    })).status).toBe(200);

    await call('/api/customer/auth/password-reset', { method: 'POST', body: { identifier: 'revalidate@x.com' } });
    await waitForOtp(t.db, 'revalidate@x.com', 'VN', 3000, 'reset');
    // Equal to the customer's phone number, which the reset request did not name.
    const res = await call('/api/customer/auth/password-reset/confirm', {
      method: 'POST', body: { identifier: 'revalidate@x.com', code: '123456', newPassword: '+84912000003' },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('weak_password');
    expect(await customers().passwordHashOf(me.id)).not.toBeNull();
    expect((await customerLogin(t, 'revalidate@x.com', { password: NEW_PW })).sessionCookie).toBeTruthy();
  });
});
