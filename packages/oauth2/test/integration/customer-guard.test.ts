import 'reflect-metadata';
import { Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionStore } from '../../src/bff/session.store';
import { CUSTOMER_SESSIONS, STOREFRONT_CLIENT_ID, STOREFRONT_MOBILE_CLIENT_ID } from '../../src/constants';
import type { AuthHooks } from '../../src/customers/auth-hooks';
import { CustomerService } from '../../src/customers/customer.service';
import { CurrentUser, type RequestUser } from '../../src/guard/current-user.decorator';
import { CurrentCustomer, CustomerAuth, type RequestCustomer } from '../../src/guard/customer-auth.decorator';
import { CustomerAuthenticator } from '../../src/guard/customer-authenticator';
import { Public } from '../../src/guard/public.decorator';
import { FixedOtpGenerator } from '../../src/otp/otp.types';
import { sha256 } from '../../src/security/crypto';
import { SessionStore as AdminSessionStore } from '../../src/bff/session.store';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import {
  customerLogin,
  finishCustomerLogin,
  startCustomerInteraction,
  TestCustomerLoginController,
  tokenRequest,
} from '../support/customer';
import { followToCode } from '../support/interaction';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';
const MOBILE_CB = 'com.mystore.app:/oauth/callback';

/** Customer-only routes (a project's `/api/store/**`). */
@CustomerAuth()
@Controller('api/store-probe')
class StoreProbeController {
  @Get('me')
  me(@CurrentCustomer() c: RequestCustomer, @Req() req: Request & { user?: unknown }): RequestCustomer & { hasUser: boolean } {
    return { ...c, hasUser: req.user !== undefined };
  }

  @Post('echo')
  @HttpCode(200)
  echo(@CurrentCustomer() c: RequestCustomer): { ok: true; id: string; via: string } {
    return { ok: true, id: c.id, via: c.via };
  }
}

/** Method-level decorator on an otherwise admin controller; and an admin route next to it. */
@Controller('api/mixed-probe')
class MixedProbeController {
  @CustomerAuth()
  @Get('customer')
  customer(@CurrentCustomer() c: RequestCustomer): { id: string } {
    return { id: c.id };
  }

  @Get('admin')
  admin(@CurrentUser() u: RequestUser): { id: string } {
    return { id: u.id };
  }
}

/** An optional-customer route (page actions later): public, resolves the customer when there is one. */
@Public()
@Controller('api/optional-probe')
class OptionalProbeController {
  constructor(@Inject(CustomerAuthenticator) private readonly customers: CustomerAuthenticator) {}

  @Get()
  async who(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ id: string | null }> {
    const c = await this.customers.tryAuthenticate(req, res);
    return { id: c?.id ?? null };
  }
}

/** Outside /api the admin guard does nothing, but an explicit @CustomerAuth() still applies. */
@Controller('shop-probe')
class ShopProbeController {
  @CustomerAuth()
  @Get('me')
  me(@CurrentCustomer() c: RequestCustomer): { id: string } {
    return { id: c.id };
  }
}

describe('customer guard (cookie and bearer)', () => {
  let t: TestApp;
  let adminCookie: string;
  let adminAccessToken: string;
  const hooks = {
    afterSignIn: vi.fn<NonNullable<AuthHooks['afterSignIn']>>(),
    afterSignOut: vi.fn<NonNullable<AuthHooks['afterSignOut']>>(),
  };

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
        controllers: [
          StoreProbeController, MixedProbeController, OptionalProbeController, ShopProbeController, TestCustomerLoginController,
        ],
        authHooks: [hooks],
        otp: {
          generator: new FixedOtpGenerator('123456'),
          senders: { sms: { send: async () => {} }, email: { send: async () => {} } },
        },
      },
    );
    await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: PW });
    const admin = await loginAs(t, 'admin@x.com', PW);
    adminCookie = admin.sessionCookie!;
    adminAccessToken = (await t.app.get(AdminSessionStore).get(adminCookie))!.accessToken;
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(() => {
    hooks.afterSignIn.mockReset();
    hooks.afterSignOut.mockReset();
  });

  // Each OTP sign-in waits out the resend interval of the identifier.
  const pause = () => new Promise((r) => setTimeout(r, 1100));
  const customers = () => t.app.get(CustomerService);
  const store = () => t.app.get<SessionStore>(CUSTOMER_SESSIONS);
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${t.url}${path}`, { headers });
  const post = (path: string, headers: Record<string, string> = {}) => fetch(`${t.url}${path}`, { method: 'POST', headers });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const cookie = (value: string) => ({ cookie: `oc_customer=${value}` });
  const errorCode = async (res: globalThis.Response) => ((await res.json()) as any).error.code;

  async function newCustomer(email: string): Promise<string> {
    return (await customers().createWithIdentifier({ kind: 'email', value: email, name: 'Mobile' }, true)).id;
  }

  /** A mobile app's authorization-code flow (system browser → interaction → code → token). */
  async function mobileTokens(customerId: string, amr: string[] = ['otp']): Promise<Record<string, any>> {
    const c = await startCustomerInteraction(t.url, { clientId: STOREFRONT_MOBILE_CLIENT_ID, redirectUri: MOBILE_CB });
    const resume = await finishCustomerLogin(t.url, c, customerId, amr);
    const { code } = await followToCode(t.url, resume, c.cookies, MOBILE_CB);
    const res = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, {
      grant_type: 'authorization_code', code, redirect_uri: MOBILE_CB, code_verifier: c.verifier,
    });
    expect(res.status).toBe(200);
    return { ...res.body, code, verifier: c.verifier };
  }

  it('customer cookie → 200 with { id, name, identifiers, via: cookie, clientId: storefront }; req.user never set', async () => {
    const r = await customerLogin(t, 'cookie@x.com', { name: 'Cookie' });
    const res = await get('/api/store-probe/me', cookie(r.sessionCookie!));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body).toMatchObject({ name: 'Cookie', via: 'cookie', clientId: STOREFRONT_CLIENT_ID, hasUser: false });
    expect(body.identifiers).toEqual([{ id: expect.any(String), kind: 'email', value: 'cookie@x.com', verified: true }]);
    expect((await get('/api/mixed-probe/customer', cookie(r.sessionCookie!))).status).toBe(200);
    expect((await get('/shop-probe/me', cookie(r.sessionCookie!))).status).toBe(200);
  });

  it('customer bearer (mobile access token) → 200 with via: bearer and the mobile clientId', async () => {
    const id = await newCustomer('bearer@x.com');
    const tokens = await mobileTokens(id);
    const res = await get('/api/store-probe/me', bearer(tokens.access_token));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, via: 'bearer', clientId: STOREFRONT_MOBILE_CLIENT_ID, hasUser: false });
    expect((await get('/shop-probe/me', bearer(tokens.access_token))).status).toBe(200);
  });

  it('no credentials, unknown bearer, unknown cookie → 401 unauthenticated', async () => {
    for (const headers of [{}, bearer('nope'), cookie('nope'), { authorization: 'Bearer ' }]) {
      const res = await get('/api/store-probe/me', headers);
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe('unauthenticated');
    }
    expect((await get('/shop-probe/me')).status).toBe(401);
  });

  it('admin oc_session on a @CustomerAuth route → 401', async () => {
    const res = await get('/api/store-probe/me', { cookie: `oc_session=${adminCookie}` });
    expect(res.status).toBe(401);
    expect((await get('/api/mixed-probe/customer', { cookie: `oc_session=${adminCookie}` })).status).toBe(401);
    // ...while the admin route of the same controller accepts it.
    expect((await get('/api/mixed-probe/admin', { cookie: `oc_session=${adminCookie}` })).status).toBe(200);
  });

  it('customer cookie or bearer on an admin route (no decorator) → 401', async () => {
    await pause();
    const r = await customerLogin(t, 'cookie@x.com');
    expect((await get('/api/mixed-probe/admin', cookie(r.sessionCookie!))).status).toBe(401);
    const tokens = await mobileTokens(await newCustomer('bearer-admin@x.com'));
    expect((await get('/api/mixed-probe/admin', bearer(tokens.access_token))).status).toBe(401);
    expect((await get('/api/admin/users', bearer(tokens.access_token))).status).toBe(401);
  });

  it('bearer from the admin client → 401', async () => {
    expect(adminAccessToken).toBeTypeOf('string');
    const res = await get('/api/store-probe/me', bearer(adminAccessToken));
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe('unauthenticated');
  });

  it('expired bearer → 401', async () => {
    const tokens = await mobileTokens(await newCustomer('expired@x.com'));
    expect((await get('/api/store-probe/me', bearer(tokens.access_token))).status).toBe(200);
    // Expire the stored token (payload exp and row expiry), as if its TTL had passed.
    const past = Math.floor(Date.now() / 1000) - 10;
    await t.db
      .updateTable('auth_oidc_payloads')
      .set({
        payload: sql`jsonb_set(payload::jsonb, '{exp}', to_jsonb(${past}::int))`,
        expires_at: new Date(past * 1000),
      })
      .where('kind', '=', 'AccessToken')
      .where('id', '=', tokens.access_token)
      .execute();
    expect((await get('/api/store-probe/me', bearer(tokens.access_token))).status).toBe(401);
  });

  it('cookie POST with a foreign or missing Origin → 403; same Origin → 200; bearer POST without Origin → 200', async () => {
    await pause();
    const r = await customerLogin(t, 'cookie@x.com');
    const foreign = await post('/api/store-probe/echo', { ...cookie(r.sessionCookie!), origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    expect(await errorCode(foreign)).toBe('origin_mismatch');
    expect((await post('/api/store-probe/echo', cookie(r.sessionCookie!))).status).toBe(403);
    const same = await post('/api/store-probe/echo', { ...cookie(r.sessionCookie!), origin: t.url });
    expect(same.status).toBe(200);
    expect(await same.json()).toMatchObject({ ok: true, via: 'cookie' });

    const tokens = await mobileTokens(await newCustomer('post@x.com'));
    const viaBearer = await post('/api/store-probe/echo', bearer(tokens.access_token));
    expect(viaBearer.status).toBe(200);
    expect(await viaBearer.json()).toMatchObject({ ok: true, via: 'bearer' });
  });

  it('disabled customer is signed out on next request', async () => {
    await pause();
    const r = await customerLogin(t, 'disable-me@x.com');
    const id = ((await (await get('/api/store-probe/me', cookie(r.sessionCookie!))).json()) as any).id as string;
    const tokens = await mobileTokens(id);
    expect((await get('/api/store-probe/me', bearer(tokens.access_token))).status).toBe(200);

    await customers().setStatus(id, 'disabled');
    const viaCookie = await get('/api/store-probe/me', cookie(r.sessionCookie!));
    expect(viaCookie.status).toBe(401);
    expect(await store().getByHash(sha256(r.sessionCookie!))).toBeUndefined();
    expect((await get('/api/store-probe/me', bearer(tokens.access_token))).status).toBe(401);
    // The bearer's grant is gone too: its refresh token no longer works, even once re-enabled.
    await customers().setStatus(id, 'active');
    const refresh = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
    expect(refresh.status).toBe(400);
  });

  it('cookie session refreshes an expired access token (like the admin path)', async () => {
    await pause();
    const r = await customerLogin(t, 'refresh@x.com');
    const idHash = sha256(r.sessionCookie!);
    const before = (await store().getByHash(idHash))!;
    await t.db
      .updateTable('auth_customer_sessions')
      .set({ access_expires_at: new Date(Date.now() - 1000) })
      .where('id_hash', '=', idHash)
      .execute();
    expect((await get('/api/store-probe/me', cookie(r.sessionCookie!))).status).toBe(200);
    const after = (await store().getByHash(idHash))!;
    expect(after.accessToken).not.toBe(before.accessToken);
    expect(after.accessExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect(after.refreshToken).not.toBe(before.refreshToken);
  });

  it('cookie session whose refresh fails → 401 and the row is gone', async () => {
    await pause();
    const r = await customerLogin(t, 'refresh-fail@x.com');
    const idHash = sha256(r.sessionCookie!);
    const s = (await store().getByHash(idHash))!;
    await t.db.deleteFrom('auth_oidc_payloads').where('kind', '=', 'RefreshToken').where('id', '=', s.refreshToken!).execute();
    await t.db
      .updateTable('auth_customer_sessions')
      .set({ access_expires_at: new Date(Date.now() - 1000) })
      .where('id_hash', '=', idHash)
      .execute();
    expect((await get('/api/store-probe/me', cookie(r.sessionCookie!))).status).toBe(401);
    expect(await store().getByHash(idHash)).toBeUndefined();
  });

  it('mobile sign-in fires afterSignIn exactly once when the code is exchanged (method from the interaction, mobile clientId); not on refresh', async () => {
    const id = await newCustomer('hook@x.com');
    const tokens = await mobileTokens(id, ['pwd']);
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);
    const [c, ctx] = hooks.afterSignIn.mock.calls[0]!;
    expect(c.id).toBe(id);
    expect(ctx).toMatchObject({ method: 'password', clientId: STOREFRONT_MOBILE_CLIENT_ID });
    expect(ctx.db).toBeDefined();

    // A refresh fires nothing; replaying the code fails (and revokes the grant) and fires nothing.
    const refreshed = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
    expect(refreshed.status).toBe(200);
    const replay = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, {
      grant_type: 'authorization_code', code: tokens.code, redirect_uri: MOBILE_CB, code_verifier: tokens.verifier,
    });
    expect(replay.status).toBe(400);
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);

    hooks.afterSignIn.mockReset();
    await mobileTokens(id, ['otp']);
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignIn.mock.calls[0]![1]).toMatchObject({ method: 'otp', clientId: STOREFRONT_MOBILE_CLIENT_ID });
  });

  it('the storefront BFF sign-in fires afterSignIn once (not again for its own code exchange)', async () => {
    await pause();
    await customerLogin(t, 'cookie@x.com');
    expect(hooks.afterSignIn).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignIn.mock.calls[0]![1]).toMatchObject({ clientId: STOREFRONT_CLIENT_ID });
  });

  it('an admin sign-in (admin client code exchange) fires no customer afterSignIn', async () => {
    await loginAs(t, 'admin@x.com', PW);
    expect(hooks.afterSignIn).not.toHaveBeenCalled();
  });

  it('POST /api/customer/auth/logout with a bearer revokes the grant (refresh then fails) and fires afterSignOut', async () => {
    const id = await newCustomer('bearer-out@x.com');
    const tokens = await mobileTokens(id);
    const res = await post('/api/customer/auth/logout', bearer(tokens.access_token));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(hooks.afterSignOut).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignOut.mock.calls[0]![0].id).toBe(id);
    expect(hooks.afterSignOut.mock.calls[0]![1]).toMatchObject({ clientId: STOREFRONT_MOBILE_CLIENT_ID });

    const refresh = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
    expect(refresh.status).toBe(400);
    expect((await get('/api/store-probe/me', bearer(tokens.access_token))).status).toBe(401);
    const grants = await t.db
      .selectFrom('auth_oidc_payloads')
      .select('id')
      .where('kind', '=', 'Grant')
      .where(sql<string>`payload->>'accountId'`, '=', id)
      .execute();
    expect(grants).toEqual([]);
  });

  it('GET /api/customer/auth/me with a bearer → the customer', async () => {
    const id = await newCustomer('bearer-me@x.com');
    const tokens = await mobileTokens(id);
    const res = await get('/api/customer/auth/me', bearer(tokens.access_token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, name: 'Mobile', identifiers: [{ id: expect.any(String), kind: 'email', value: 'bearer-me@x.com', verified: true }] });
  });

  it('a new BFF sign-in deletes the session row behind the incoming oc_customer cookie', async () => {
    await pause();
    const first = await customerLogin(t, 'switch@x.com');
    await pause();
    const second = await customerLogin(t, 'switch@x.com', { cookies: first.cookies });
    expect(second.sessionCookie).toBeDefined();
    expect(second.sessionCookie).not.toBe(first.sessionCookie);
    expect(await store().getByHash(sha256(first.sessionCookie!))).toBeUndefined();
    expect(await store().getByHash(sha256(second.sessionCookie!))).toBeDefined();
  });

  it('tryAuthenticate: undefined without (valid) credentials, the customer with them', async () => {
    expect(await (await get('/api/optional-probe')).json()).toEqual({ id: null });
    expect(await (await get('/api/optional-probe', cookie('nope'))).json()).toEqual({ id: null });
    expect(await (await get('/api/optional-probe', bearer('nope'))).json()).toEqual({ id: null });
    const id = await newCustomer('optional@x.com');
    const tokens = await mobileTokens(id);
    expect(await (await get('/api/optional-probe', bearer(tokens.access_token))).json()).toEqual({ id });
  });
});
