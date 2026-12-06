import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OAuth2Config } from '../../src/config/schema';
import { OAUTH2_CONFIG, RATE_LIMITER, STOREFRONT_CLIENT_ID } from '../../src/constants';
import { AuthHookError, type AuthHooks } from '../../src/customers/auth-hooks';
import { CustomerService } from '../../src/customers/customer.service';
import { SignInSettingsService, defaultSignInMethods } from '../../src/customers/sign-in-settings.service';
import { storefrontClientSecret } from '../../src/clients/clients';
import { FixedOtpGenerator, type OtpMessage } from '../../src/otp/otp.types';
import { PasswordService } from '../../src/security/password';
import type { RateLimiter } from '../../src/security/rate-limiter';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import {
  customerInteractionPost as post,
  customerOtpSignIn,
  decodeJwt,
  startCustomerInteraction,
  tokenRequest,
  waitForOtp,
} from '../support/customer';
import { followToCode, startInteraction } from '../support/interaction';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';
const CUSTOMER_PW = 'customer secret pw';

describe('customer interaction routes', () => {
  let t: TestApp;
  let adminId: string;
  let sent: OtpMessage[];
  const hooks = {
    beforeSignUp: vi.fn<NonNullable<AuthHooks['beforeSignUp']>>(),
    afterSignUp: vi.fn<NonNullable<AuthHooks['afterSignUp']>>(),
    afterSignIn: vi.fn<NonNullable<AuthHooks['afterSignIn']>>(),
  };

  beforeAll(async () => {
    t = await createTestApp(
      {},
      {
        auth: {
          storefront: { enabled: true, otp: { perIpPerHour: 1000 } },
          rateLimit: { loginPerIp: { limit: 1000 } },
        },
        authHooks: [hooks],
        otp: {
          generator: new FixedOtpGenerator('123456'),
          senders: { sms: { send: async (m) => void sent.push(m) }, email: { send: async (m) => void sent.push(m) } },
        },
      },
    );
    adminId = (await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: PW })).id;
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(() => {
    sent = [];
    hooks.beforeSignUp.mockReset();
    hooks.afterSignUp.mockReset();
    hooks.afterSignIn.mockReset();
  });

  const cbUrl = () => `${t.url}/api/customer/auth/callback`;
  const customers = () => t.app.get(CustomerService);
  const events = (type: string) =>
    t.db.selectFrom('auth_audit_events').selectAll().where('type', '=', type).orderBy('at').execute();
  const countCustomers = async () =>
    Number((await t.db.selectFrom('auth_customers').select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
  const exchange = async (started: Awaited<ReturnType<typeof startCustomerInteraction>>, resume: string) => {
    const { code } = await followToCode(t.url, resume, started.cookies, cbUrl());
    const res = await tokenRequest(
      t.url,
      STOREFRONT_CLIENT_ID,
      { grant_type: 'authorization_code', code, redirect_uri: cbUrl(), code_verifier: started.verifier },
      storefrontClientSecret(t.app.get<OAuth2Config>(OAUTH2_CONFIG)),
    );
    expect(res.status).toBe(200);
    return decodeJwt(res.body.id_token);
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('new phone: otp → 202, verify → redirectTo; customer created with a verified identifier; afterSignUp; amr otp', async () => {
    const c = await startCustomerInteraction(t.url);
    const r = await post(t.url, c, 'otp', { identifier: '0912 345 001' });
    expect(r.status).toBe(202);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.body).toEqual({ resendAfterSec: 60 });
    await waitForOtp(t.db, '0912345001');
    expect(sent).toEqual([{ channel: 'sms', to: '+84912345001', code: '123456', purpose: 'login' }]);

    const v = await post(t.url, c, 'otp/verify', { identifier: '+84912345001', code: '123456' });
    expect(v.status).toBe(200);
    expect(v.headers.get('cache-control')).toBe('no-store');
    expect(new URL(v.body.redirectTo, t.url).pathname).toBe(`/oauth2/auth/${c.uid}`);

    const cust = await customers().findByIdentifier('phone', '+84912345001');
    expect(cust).toMatchObject({ status: 'active', name: null });
    expect(cust!.identifiers).toEqual([expect.objectContaining({ kind: 'phone', value: '+84912345001', verified: true })]);
    expect(hooks.beforeSignUp).toHaveBeenCalledTimes(1);
    expect(hooks.beforeSignUp.mock.calls[0]![0]).toEqual({ identifier: { kind: 'phone', value: '+84912345001' } });
    expect(hooks.afterSignUp).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignUp.mock.calls[0]![0]).toMatchObject({ id: cust!.id });
    // afterSignIn belongs to the BFF callback / token endpoint (Tasks 9/10).
    expect(hooks.afterSignIn).not.toHaveBeenCalled();

    expect((await events('customer.otp_sent')).at(-1)!.meta).toMatchObject({ kind: 'phone' });
    expect((await events('customer.signup')).at(-1)!.meta).toMatchObject({ customerId: cust!.id, kind: 'phone' });
    expect((await events('customer.login_succeeded')).at(-1)!.meta).toMatchObject({ customerId: cust!.id, method: 'otp' });
    // The customer_id column is written for customer.* events (meta kept as is).
    expect((await events('customer.login_succeeded')).at(-1)!.customer_id).toBe(cust!.id);
    expect((await events('customer.signup')).at(-1)!.customer_id).toBe(cust!.id);

    const id = await exchange(c, v.body.redirectTo);
    expect(id.sub).toBe(cust!.id);
    expect(id.amr).toEqual(['otp']);
  });

  it('beforeSignUp can set the name; the name from the body reaches it', async () => {
    hooks.beforeSignUp.mockImplementation((input) => ({ name: `${input.name}!` }));
    const c = await startCustomerInteraction(t.url);
    await customerOtpSignIn(t, c, 'new-name@x.com', { name: 'Ann' });
    expect(hooks.beforeSignUp.mock.calls[0]![0]).toEqual({ identifier: { kind: 'email', value: 'new-name@x.com' }, name: 'Ann' });
    expect(await customers().findByIdentifier('email', 'new-name@x.com')).toMatchObject({ name: 'Ann!' });
  });

  it('beforeSignUp throwing AuthHookError("blocked") → 422 blocked and no customer', async () => {
    hooks.beforeSignUp.mockImplementation(() => {
      throw new AuthHookError('blocked', 'No sign-ups from here');
    });
    const before = await countCustomers();
    const c = await startCustomerInteraction(t.url);
    expect((await post(t.url, c, 'otp', { identifier: 'blocked@x.com' })).status).toBe(202);
    await waitForOtp(t.db, 'blocked@x.com');
    const v = await post(t.url, c, 'otp/verify', { identifier: 'blocked@x.com', code: '123456' });
    expect(v.status).toBe(422);
    expect(v.body.error.code).toBe('blocked');
    expect(await countCustomers()).toBe(before);
    expect(await customers().findByIdentifier('email', 'blocked@x.com')).toBeUndefined();
    expect(hooks.afterSignUp).not.toHaveBeenCalled();
  });

  it('a hook write inside beforeSignUp is rolled back when a later step fails (one transaction)', async () => {
    // The hook itself claims the identifier through ctx.db, so the insert that follows fails (409).
    hooks.beforeSignUp.mockImplementation(async (input, ctx) => {
      const row = await ctx.db.insertInto('auth_customers').values({ name: 'hook-row' } as never).returning('id').executeTakeFirstOrThrow();
      await ctx.db
        .insertInto('auth_customer_identifiers')
        .values({ customer_id: row.id, kind: input.identifier.kind, value: input.identifier.value } as never)
        .execute();
    });
    const c = await startCustomerInteraction(t.url);
    expect((await post(t.url, c, 'otp', { identifier: 'rollback@x.com' })).status).toBe(202);
    await waitForOtp(t.db, 'rollback@x.com');
    const v = await post(t.url, c, 'otp/verify', { identifier: 'rollback@x.com', code: '123456' });
    expect(v.status).toBe(409);
    const hookRow = await t.db.selectFrom('auth_customers').select('id').where('name', '=', 'hook-row').executeTakeFirst();
    expect(hookRow).toBeUndefined();
    expect(await customers().findByIdentifier('email', 'rollback@x.com')).toBeUndefined();
  });

  it('beforeSignUp cannot change the identifier: a different one is ignored, its name is used, the original is verified', async () => {
    hooks.beforeSignUp.mockImplementation(() => ({ identifier: { kind: 'email', value: 'other@x.com' }, name: 'Hooked' }));
    const c = await startCustomerInteraction(t.url);
    const resume = await customerOtpSignIn(t, c, 'typed@x.com');
    expect(await customers().findByIdentifier('email', 'other@x.com')).toBeUndefined();
    const cust = await customers().findByIdentifier('email', 'typed@x.com');
    expect(cust).toMatchObject({ name: 'Hooked' });
    expect(cust!.identifiers).toEqual([expect.objectContaining({ kind: 'email', value: 'typed@x.com', verified: true })]);
    expect((await exchange(c, resume)).sub).toBe(cust!.id);
  });

  it('beforeSignUp returning an invalid identifier or another kind: ignored too', async () => {
    hooks.beforeSignUp.mockImplementationOnce(() => ({ identifier: { kind: 'email', value: 'not an identifier' } }));
    await customerOtpSignIn(t, await startCustomerInteraction(t.url), 'badhook@x.com');
    expect((await customers().findByIdentifier('email', 'badhook@x.com'))!.identifiers[0]).toMatchObject({ verified: true });

    hooks.beforeSignUp.mockImplementationOnce(() => ({ identifier: { kind: 'phone', value: '+84912345777' }, name: 'P' }));
    await customerOtpSignIn(t, await startCustomerInteraction(t.url), 'kindhook@x.com');
    expect(await customers().findByIdentifier('phone', '+84912345777')).toBeUndefined();
    const cust = await customers().findByIdentifier('email', 'kindhook@x.com');
    expect(cust).toMatchObject({ name: 'P' });
    expect(cust!.identifiers).toEqual([expect.objectContaining({ kind: 'email', value: 'kindhook@x.com', verified: true })]);
  });

  it('existing customer: verify marks the identifier verified, no sign-up hooks, same account', async () => {
    const existing = await customers().createWithIdentifier({ kind: 'email', value: 'existing@x.com', name: 'Ex' }, false);
    const c = await startCustomerInteraction(t.url);
    const resume = await customerOtpSignIn(t, c, ' Existing@X.com ', { name: 'ignored' });
    const after = await customers().findById(existing.id);
    expect(after!.identifiers[0]!.verified).toBe(true);
    expect(after!.name).toBe('Ex');
    expect(hooks.beforeSignUp).not.toHaveBeenCalled();
    expect(hooks.afterSignUp).not.toHaveBeenCalled();
    const lastLogin = await t.db.selectFrom('auth_customers').select('last_login_at').where('id', '=', existing.id).executeTakeFirstOrThrow();
    expect(lastLogin.last_login_at).not.toBeNull();
    expect((await exchange(c, resume)).sub).toBe(existing.id);
  });

  it('unknown and disabled identifiers → 202 with an identical body; the disabled one gets no code', async () => {
    const off = await customers().createWithIdentifier({ kind: 'email', value: 'off@x.com' }, true);
    await customers().setStatus(off.id, 'disabled');
    const c = await startCustomerInteraction(t.url);
    const unknown = await post(t.url, c, 'otp', { identifier: 'nobody@x.com' });
    const disabled = await post(t.url, c, 'otp', { identifier: 'off@x.com' });
    expect(unknown.status).toBe(202);
    expect(disabled.status).toBe(202);
    expect(disabled.body).toEqual(unknown.body);
    expect(disabled.headers.get('cache-control')).toBe(unknown.headers.get('cache-control'));
    await waitForOtp(t.db, 'nobody@x.com');
    await sleep(50);
    expect(sent.map((m) => m.to)).toEqual(['nobody@x.com']);
    const rows = await t.db.selectFrom('auth_customer_otps').select('id').where('value', '=', 'off@x.com').execute();
    expect(rows).toEqual([]);
    // A disabled customer with no code cannot finish anything.
    const v = await post(t.url, c, 'otp/verify', { identifier: 'off@x.com', code: '123456' });
    expect(v.status).toBe(401);
    expect(v.body.error.code).toBe('invalid_code');
  });

  it('wrong code → 401 invalid_code, audited customer.login_failed', async () => {
    const c = await startCustomerInteraction(t.url);
    expect((await post(t.url, c, 'otp', { identifier: 'wrong@x.com' })).status).toBe(202);
    await waitForOtp(t.db, 'wrong@x.com');
    const v = await post(t.url, c, 'otp/verify', { identifier: 'wrong@x.com', code: '000000' });
    expect(v.status).toBe(401);
    expect(v.body.error.code).toBe('invalid_code');
    expect((await events('customer.login_failed')).at(-1)!.meta).toMatchObject({ method: 'otp', reason: 'invalid_code' });
    expect(await customers().findByIdentifier('email', 'wrong@x.com')).toBeUndefined();
  });

  it('expired code and exhausted attempts answer exactly like a disabled customer (no code); real reason audited', async () => {
    const off = await customers().createWithIdentifier({ kind: 'email', value: 'uniform-off@x.com' }, true);
    await customers().setStatus(off.id, 'disabled');
    await customers().createWithIdentifier({ kind: 'email', value: 'uniform-on@x.com' }, true);
    await customers().createWithIdentifier({ kind: 'email', value: 'uniform-on2@x.com' }, true);
    const c = await startCustomerInteraction(t.url);
    const shape = (r: { status: number; body: any }) => ({ status: r.status, body: r.body });
    const codeRow = (value: string) => t.db.updateTable('auth_customer_otps').where('value', '=', value).where('purpose', '=', 'login');

    expect((await post(t.url, c, 'otp', { identifier: 'uniform-on@x.com' })).status).toBe(202);
    expect((await post(t.url, c, 'otp', { identifier: 'uniform-on2@x.com' })).status).toBe(202);
    await waitForOtp(t.db, 'uniform-on@x.com');
    await waitForOtp(t.db, 'uniform-on2@x.com');
    await codeRow('uniform-on@x.com').set({ expires_at: new Date(Date.now() - 1000) }).execute();
    await codeRow('uniform-on2@x.com').set({ attempts: 5 }).execute();

    const disabled = shape(await post(t.url, c, 'otp/verify', { identifier: 'uniform-off@x.com', code: '123456' }));
    const expired = shape(await post(t.url, c, 'otp/verify', { identifier: 'uniform-on@x.com', code: '123456' }));
    const exhausted = shape(await post(t.url, c, 'otp/verify', { identifier: 'uniform-on2@x.com', code: '123456' }));
    expect(disabled).toMatchObject({ status: 401, body: { error: { code: 'invalid_code' } } });
    expect(expired).toEqual(disabled);
    expect(exhausted).toEqual(disabled);
    const reasons = (await events('customer.login_failed')).slice(-3).map((e: any) => e.meta.reason);
    expect(reasons).toEqual(['invalid_code', 'code_expired', 'code_expired']);
  });

  it('invalid identifier → 422 invalid_identifier on every route', async () => {
    const c = await startCustomerInteraction(t.url);
    for (const [path, body] of [
      ['otp', { identifier: 'nope' }],
      ['otp/verify', { identifier: 'nope', code: '123456' }],
      ['password', { identifier: 'nope', password: 'x' }],
    ] as const) {
      const r = await post(t.url, c, path, body);
      expect(r.status, path).toBe(422);
      expect(r.body.error.code, path).toBe('invalid_identifier');
    }
  });

  describe('password', () => {
    let pwCustomerId: string;
    beforeAll(async () => {
      const c = await customers().createWithIdentifier({ kind: 'phone', value: '+84912345100' }, true);
      pwCustomerId = c.id;
      await customers().setPassword(c.id, await t.app.get(PasswordService).hash(CUSTOMER_PW));
      const u = await customers().createWithIdentifier({ kind: 'email', value: 'unverified@x.com' }, false);
      await customers().setPassword(u.id, await t.app.get(PasswordService).hash(CUSTOMER_PW));
    });

    it('verified identifier + right password → redirectTo; amr pwd', async () => {
      const c = await startCustomerInteraction(t.url);
      const r = await post(t.url, c, 'password', { identifier: '84912345100', password: CUSTOMER_PW });
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(new URL(r.body.redirectTo, t.url).pathname).toBe(`/oauth2/auth/${c.uid}`);
      expect((await events('customer.login_succeeded')).at(-1)!.meta).toMatchObject({ customerId: pwCustomerId, method: 'password' });
      const id = await exchange(c, r.body.redirectTo);
      expect(id.sub).toBe(pwCustomerId);
      expect(id.amr).toEqual(['pwd']);
    });

    it('wrong password, unverified identifier, unknown identifier → 401 invalid_credentials (dummy verify for unknown)', async () => {
      const pw = t.app.get(PasswordService);
      const dummy = vi.spyOn(pw, 'verifyDummy');
      try {
        const c = await startCustomerInteraction(t.url);
        const wrong = await post(t.url, c, 'password', { identifier: '+84912345100', password: 'nope nope nope' });
        const unverified = await post(t.url, c, 'password', { identifier: 'unverified@x.com', password: CUSTOMER_PW });
        expect(dummy).toHaveBeenCalledTimes(1);
        const unknown = await post(t.url, c, 'password', { identifier: 'ghost@x.com', password: CUSTOMER_PW });
        expect(dummy).toHaveBeenCalledTimes(2);
        for (const r of [wrong, unverified, unknown]) {
          expect(r.status).toBe(401);
          expect(r.body).toEqual(wrong.body);
          expect(r.body.error.code).toBe('invalid_credentials');
        }
        expect((await events('customer.login_failed')).at(-1)!.meta).toMatchObject({ method: 'password', reason: 'invalid_credentials' });
      } finally {
        dummy.mockRestore();
      }
    });

    it('disabled customer with the right password → 403 account_disabled', async () => {
      const off = await customers().createWithIdentifier({ kind: 'email', value: 'pw-off@x.com' }, true);
      await customers().setPassword(off.id, await t.app.get(PasswordService).hash(CUSTOMER_PW));
      await customers().setStatus(off.id, 'disabled');
      const c = await startCustomerInteraction(t.url);
      const r = await post(t.url, c, 'password', { identifier: 'pw-off@x.com', password: CUSTOMER_PW });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('account_disabled');
    });
  });

  describe('sign-in settings', () => {
    const settings = () => t.app.get(SignInSettingsService);
    afterAll(async () => {
      await settings().put(defaultSignInMethods(), adminId);
    });

    it('method off → 422 method_disabled; kind off → 422 identifier_kind_disabled', async () => {
      await settings().put({ email: { enabled: true, otp: false, password: true }, phone: { enabled: false, otp: true, password: true } }, adminId);
      const c = await startCustomerInteraction(t.url);
      const otp = await post(t.url, c, 'otp', { identifier: 'm@x.com' });
      expect(otp.status).toBe(422);
      expect(otp.body.error.code).toBe('method_disabled');
      const verify = await post(t.url, c, 'otp/verify', { identifier: 'm@x.com', code: '123456' });
      expect(verify.body.error.code).toBe('method_disabled');
      const phone = await post(t.url, c, 'otp', { identifier: '0912345999' });
      expect(phone.status).toBe(422);
      expect(phone.body.error.code).toBe('identifier_kind_disabled');
      const phonePw = await post(t.url, c, 'password', { identifier: '0912345999', password: 'x' });
      expect(phonePw.body.error.code).toBe('identifier_kind_disabled');

      await settings().put({ email: { enabled: true, otp: true, password: false }, phone: { enabled: true, otp: true, password: true } }, adminId);
      const pw = await post(t.url, c, 'password', { identifier: 'm@x.com', password: 'x' });
      expect(pw.status).toBe(422);
      expect(pw.body.error.code).toBe('method_disabled');
    });
  });

  it('same-origin check: a foreign or missing Origin → 403 on every route', async () => {
    const c = await startCustomerInteraction(t.url);
    for (const [path, body] of [
      ['otp', { identifier: 'origin@x.com' }],
      ['otp/verify', { identifier: 'origin@x.com', code: '123456' }],
      ['password', { identifier: 'origin@x.com', password: 'x' }],
    ] as const) {
      for (const origin of ['https://evil.example', null]) {
        const r = await post(t.url, c, path, body, { origin });
        expect(r.status, `${path} ${origin}`).toBe(403);
        expect(r.body.error.code).toBe('origin_mismatch');
        expect(r.headers.get('cache-control')).toBe('no-store');
      }
    }
    expect(sent).toEqual([]);
  });

  it('cross-realm: customer routes on an admin interaction → 404; admin login on a customer interaction → 404', async () => {
    const a = await startInteraction(t.url);
    for (const [path, body] of [
      ['otp', { identifier: 'realm@x.com' }],
      ['otp/verify', { identifier: 'realm@x.com', code: '123456' }],
      ['password', { identifier: 'realm@x.com', password: 'x' }],
    ] as const) {
      const r = await post(t.url, a, path, body);
      expect(r.status, path).toBe(404);
      expect(r.body.error.code).toBe('not_found');
    }
    const c = await startCustomerInteraction(t.url);
    const admin = await c.cookies.fetch(`${t.url}/oauth2/interaction/${c.uid}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@x.com', password: PW }),
    });
    expect(admin.status).toBe(404);
    expect(((await admin.json()) as any).error.code).toBe('not_found');
    // The admin interaction still works through the admin route.
    const ok = await a.cookies.fetch(`${t.url}/oauth2/interaction/${a.uid}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@x.com', password: PW }),
    });
    expect(ok.status).toBe(200);
  });

  it('admin GET /oauth2/interaction/:uid on a customer interaction → 404; on an admin one → 200', async () => {
    const c = await startCustomerInteraction(t.url);
    const r = await c.cookies.fetch(`${t.url}/oauth2/interaction/${c.uid}`);
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(((await r.json()) as any).error.code).toBe('not_found');
    const a = await startInteraction(t.url);
    expect((await a.cookies.fetch(`${t.url}/oauth2/interaction/${a.uid}`)).status).toBe(200);
  });

  it('unknown / expired interaction → { redirectTo: <loginPath>?error=login_expired }', async () => {
    const c = await startCustomerInteraction(t.url);
    const r = await post(t.url, { ...c, uid: 'not-the-uid' }, 'otp', { identifier: 'exp@x.com' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ redirectTo: '/account/login?error=login_expired' });
  });

  it('a browser holding an admin provider session signs in as the customer, never as the admin', async () => {
    const admin = await loginAs(t, 'admin@x.com', PW);
    const c = await startCustomerInteraction(t.url, { cookies: admin.cookies });
    const resume = await customerOtpSignIn(t, c, 'switch@x.com');
    const cust = await customers().findByIdentifier('email', 'switch@x.com');
    const id = await exchange(c, resume);
    expect(id.sub).toBe(cust!.id);
    expect(id.sub).not.toBe(adminId);
  });

  it('rate limits use customer-login:ip / customer-login:id keys; limited → 429 rate_limited', async () => {
    const limiter = t.app.get<RateLimiter>(RATE_LIMITER);
    const hit = vi.spyOn(limiter, 'hit');
    try {
      const c = await startCustomerInteraction(t.url);
      await post(t.url, c, 'password', { identifier: 'rl@x.com', password: 'x' });
      const keys = hit.mock.calls.map((call) => call[0]);
      expect(keys.some((k) => k.startsWith('customer-login:ip:'))).toBe(true);
      expect(keys).toContain('customer-login:id:email:rl@x.com');

      hit.mockImplementation((key) => (key.startsWith('customer-login:id:') ? { ok: false, retryAfterSec: 42 } : { ok: true, retryAfterSec: 0 }));
      for (const [path, body] of [
        ['otp/verify', { identifier: 'rl@x.com', code: '123456' }],
        ['password', { identifier: 'rl@x.com', password: 'x' }],
      ] as const) {
        const r = await post(t.url, c, path, body);
        expect(r.status, path).toBe(429);
        expect(r.body.error.code).toBe('rate_limited');
        expect(r.headers.get('retry-after')).toBe('42');
      }
      expect((await events('customer.login_failed')).at(-1)!.meta).toMatchObject({ reason: 'rate_limited' });
    } finally {
      hit.mockRestore();
    }
  });
});
