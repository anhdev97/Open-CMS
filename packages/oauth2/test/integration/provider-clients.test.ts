import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildClients, realmOf, storefrontClientSecret } from '../../src/clients/clients';
import { loadConfig, type OAuth2Config } from '../../src/config/schema';
import {
  ADMIN_CLIENT_ID,
  CUSTOMER_SCOPES,
  OAUTH2_CONFIG,
  STOREFRONT_CLIENT_ID,
  STOREFRONT_MOBILE_CLIENT_ID,
  STOREFRONT_WEB_CLIENT_ID,
} from '../../src/constants';
import { CustomerService } from '../../src/customers/customer.service';
import { ProviderService } from '../../src/provider/provider.service';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import {
  decodeJwt,
  finishCustomerLogin,
  followUntilOutside,
  startCustomerInteraction,
  TestCustomerLoginController,
  tokenRequest,
} from '../support/customer';
import { CookieJar, followToCode, startInteraction } from '../support/interaction';
import { adminClientSecret } from '../../src/provider/provider.factory';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';
const MOBILE_CB = 'com.mystore.app:/oauth/callback';
// refreshToken > sessionAbsolute: refresh tokens must be clamped to sessionAbsolute.
const SF_ABSOLUTE = 5_000_000;
const storefront = {
  enabled: true,
  mobile: { redirectUris: [MOBILE_CB] },
  ttl: { accessToken: 321, refreshToken: 7_776_000, sessionAbsolute: SF_ABSOLUTE },
};
const ADMIN_ABSOLUTE = 30 * 86400;

describe('buildClients / realmOf', () => {
  const cfg = (sf: Record<string, unknown> = {}) =>
    loadConfig({ OPENCLOUDCMS_SECRET: Buffer.alloc(32, 1).toString('hex'), OPENCLOUDCMS_PUBLIC_URL: 'https://cms.test' }, { storefront: sf });

  it('admin only when the storefront is disabled', () => {
    expect(buildClients(cfg(), ['https://shop.example/cb']).map((c) => c.id)).toEqual([ADMIN_CLIENT_ID]);
  });

  it('storefront clients when enabled; mobile only with redirect URIs', () => {
    expect(buildClients(cfg({ enabled: true }), []).map((c) => c.id)).toEqual([ADMIN_CLIENT_ID, STOREFRONT_CLIENT_ID, STOREFRONT_WEB_CLIENT_ID]);
    const all = buildClients(cfg({ enabled: true, mobile: { redirectUris: [MOBILE_CB] } }), ['https://shop.example/cb']);
    expect(all.map((c) => c.id)).toEqual([ADMIN_CLIENT_ID, STOREFRONT_CLIENT_ID, STOREFRONT_MOBILE_CLIENT_ID, STOREFRONT_WEB_CLIENT_ID]);
    const byId = Object.fromEntries(all.map((c) => [c.id, c]));
    expect(byId[STOREFRONT_CLIENT_ID]).toMatchObject({
      realm: 'customer', kind: 'confidential', loginPath: '/account/login',
      redirectUris: ['https://cms.test/api/customer/auth/callback'], postLogoutRedirectUris: ['https://cms.test/'],
    });
    expect(byId[STOREFRONT_MOBILE_CLIENT_ID]).toMatchObject({ realm: 'customer', kind: 'public', redirectUris: [MOBILE_CB], refreshTokens: true });
    expect(byId[STOREFRONT_WEB_CLIENT_ID]).toMatchObject({ realm: 'customer', kind: 'public', redirectUris: ['https://shop.example/cb'] });
    expect(byId[STOREFRONT_CLIENT_ID].scopes).toEqual(CUSTOMER_SCOPES);
    expect(byId[ADMIN_CLIENT_ID]).toMatchObject({ realm: 'admin', kind: 'confidential', loginPath: '/admin/login' });
  });

  it('realmOf', () => {
    expect(realmOf(ADMIN_CLIENT_ID)).toBe('admin');
    expect(realmOf(STOREFRONT_CLIENT_ID)).toBe('customer');
    expect(realmOf(STOREFRONT_MOBILE_CLIENT_ID)).toBe('customer');
    expect(realmOf(STOREFRONT_WEB_CLIENT_ID)).toBe('customer');
    expect(realmOf('nope')).toBeUndefined();
  });
});

describe('provider clients and realms (storefront enabled)', () => {
  let t: TestApp;
  let adminId: string;
  let customerId: string;

  beforeAll(async () => {
    t = await createTestApp({}, { auth: { storefront }, controllers: [TestCustomerLoginController] });
    adminId = (await t.app.get(UserService).create({ email: 'admin@x.com', name: 'Admin', password: PW })).id;
    customerId = (await t.app.get(CustomerService).createWithIdentifier({ kind: 'email', value: 'c@x.com', name: 'Cust' }, true)).id;
  });
  afterAll(async () => {
    await t?.close();
  });

  /** The admin password route (unchanged), like the admin SPA calls it. */
  async function finishAdminLogin(uid: string, cookies: CookieJar): Promise<string> {
    const res = await cookies.fetch(`${t.url}/oauth2/interaction/${uid}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@x.com', password: PW }),
    });
    expect(res.status).toBe(200);
    return new URL(((await res.json()) as { redirectTo: string }).redirectTo, t.url).toString();
  }

  const cbUrl = () => `${t.url}/api/customer/auth/callback`;
  const secret = () => storefrontClientSecret(t.app.get<OAuth2Config>(OAUTH2_CONFIG));

  it('authorize with opencloudcms-storefront redirects to /account/login?uid=; admin still /admin/login', async () => {
    const c = await startCustomerInteraction(t.url);
    expect(c.uid).toBeTruthy();
    const a = await startInteraction(t.url);
    expect(a.uid).toBeTruthy();
  });

  it('admin provider session does not leak into storefront', async () => {
    const admin = await loginAs(t, 'admin@x.com', PW);
    expect(admin.sessionCookie).toBeTruthy();
    expect(admin.cookies.header(`${t.url}/oauth2/auth`)).toMatch(/_session=/);
    // Same browser, no prompt=login: must land on the customer login page, never on the callback with a code.
    const started = await startCustomerInteraction(t.url, { cookies: admin.cookies });
    expect(started.uid).toBeTruthy();
  });

  it('customer provider session does not leak into admin', async () => {
    const c = await startCustomerInteraction(t.url);
    const resume = await finishCustomerLogin(t.url, c, customerId);
    await followToCode(t.url, resume, c.cookies, cbUrl());
    expect(c.cookies.header(`${t.url}/oauth2/auth`)).toMatch(/_session=/);
    const a = await startInteraction(t.url, { cookies: c.cookies });
    expect(a.uid).toBeTruthy();
  });

  it('an admin user id on a customer client gets no code (findAccount is realm-scoped)', async () => {
    const c = await startCustomerInteraction(t.url);
    const resume = await finishCustomerLogin(t.url, c, adminId);
    const end = await followUntilOutside(t.url, resume, c.cookies);
    expect(end.searchParams.get('code')).toBeNull();
    expect(end.pathname).toBe('/account/login');
  });

  it('a customer id on the admin client gets no code', async () => {
    const a = await startInteraction(t.url);
    const resume = await finishCustomerLogin(t.url, a, customerId);
    const end = await followUntilOutside(t.url, resume, a.cookies);
    expect(end.searchParams.get('code')).toBeNull();
    expect(end.pathname).toBe('/admin/login');
  });

  it('storefront BFF: code exchange with the derived secret; customer TTL, claims and amr', async () => {
    const c = await startCustomerInteraction(t.url);
    const resume = await finishCustomerLogin(t.url, c, customerId, ['pwd']);
    const { code } = await followToCode(t.url, resume, c.cookies, cbUrl());
    const res = await tokenRequest(
      t.url,
      STOREFRONT_CLIENT_ID,
      { grant_type: 'authorization_code', code, redirect_uri: cbUrl(), code_verifier: c.verifier },
      secret(),
    );
    expect(res.status).toBe(200);
    expect(res.body.expires_in).toBe(321);
    expect(res.body.refresh_token).toBeTypeOf('string');
    const id = decodeJwt(res.body.id_token);
    expect(id.sub).toBe(customerId);
    expect(id.amr).toEqual(['pwd']);
    expect(id.exp - id.iat).toBe(321);

    const me = await fetch(`${t.url}/oauth2/me`, { headers: { authorization: `Bearer ${res.body.access_token}` } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ sub: customerId, name: 'Cust', email: 'c@x.com', email_verified: true });
  });

  it('storefront client refuses a wrong secret', async () => {
    const res = await tokenRequest(t.url, STOREFRONT_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: 'x' }, 'wrong');
    expect(res.status).toBe(401);
  });

  it('mobile client: PKCE without secret works, issues a rotating refresh token and amr', async () => {
    const c = await startCustomerInteraction(t.url, { clientId: STOREFRONT_MOBILE_CLIENT_ID, redirectUri: MOBILE_CB });
    const resume = await finishCustomerLogin(t.url, c, customerId, ['otp']);
    const { code } = await followToCode(t.url, resume, c.cookies, MOBILE_CB);
    const res = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, {
      grant_type: 'authorization_code', code, redirect_uri: MOBILE_CB, code_verifier: c.verifier,
    });
    expect(res.status).toBe(200);
    expect(res.body.expires_in).toBe(321);
    expect(res.body.refresh_token).toBeTypeOf('string');
    expect(decodeJwt(res.body.id_token).amr).toEqual(['otp']);
    // R12: oidc-provider strips offline_access without prompt=consent; the refresh token comes from issueRefreshToken.
    expect(res.body.scope.split(' ').sort()).toEqual(['email', 'openid', 'phone', 'profile']);

    const r2 = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: res.body.refresh_token });
    expect(r2.status).toBe(200);
    expect(r2.body.refresh_token).not.toBe(res.body.refresh_token);
    // Mobile keeps a full (clamped) lifetime on rotation.
    const p2 = await payload('RefreshToken', r2.body.refresh_token);
    expect(p2.exp - p2.iat).toBe(SF_ABSOLUTE);
    const reuse = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: res.body.refresh_token });
    expect(reuse.status).toBe(400);
  });

  it('mobile client never gets a code silently from an existing customer browser session', async () => {
    const c = await startCustomerInteraction(t.url);
    await followToCode(t.url, await finishCustomerLogin(t.url, c, customerId), c.cookies, cbUrl());
    const m = await startCustomerInteraction(t.url, { clientId: STOREFRONT_MOBILE_CLIENT_ID, redirectUri: MOBILE_CB, cookies: c.cookies });
    expect(m.uid).toBeTruthy();
  });

  it('mobile client without PKCE is refused', async () => {
    const q = new URLSearchParams({ client_id: STOREFRONT_MOBILE_CLIENT_ID, response_type: 'code', scope: 'openid', redirect_uri: MOBILE_CB });
    const res = await fetch(`${t.url}/oauth2/auth?${q}`, { redirect: 'manual' });
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    const loc = new URL(res.headers.get('location') ?? '');
    expect(loc.protocol).toBe('com.mystore.app:');
    expect(loc.searchParams.get('error')).toBe('invalid_request');
    expect(loc.searchParams.get('error_description')).toMatch(/PKCE/);
    expect(loc.searchParams.get('code')).toBeNull();
  });

  const payload = async (kind: string, id: string) => {
    const row = await t.db.selectFrom('auth_oidc_payloads').select('payload').where('kind', '=', kind).where('id', '=', id).executeTakeFirstOrThrow();
    return (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as Record<string, any>;
  };

  async function mobileTokens(accountId: string) {
    const c = await startCustomerInteraction(t.url, { clientId: STOREFRONT_MOBILE_CLIENT_ID, redirectUri: MOBILE_CB });
    const { code } = await followToCode(t.url, await finishCustomerLogin(t.url, c, accountId), c.cookies, MOBILE_CB);
    const res = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, {
      grant_type: 'authorization_code', code, redirect_uri: MOBILE_CB, code_verifier: c.verifier,
    });
    expect(res.status).toBe(200);
    return { ...res.body, cookies: c.cookies } as Record<string, any>;
  }

  it('customer grants live storefront.ttl.sessionAbsolute; admin grants the admin value', async () => {
    const m = await mobileTokens(customerId);
    const rt = await payload('RefreshToken', m.refresh_token);
    const grant = await payload('Grant', rt.grantId);
    expect(grant.exp - grant.iat).toBe(SF_ABSOLUTE);

    const a = await startInteraction(t.url);
    const { code } = await followToCode(t.url, await finishAdminLogin(a.uid, a.cookies), a.cookies);
    const res = await tokenRequest(
      t.url,
      ADMIN_CLIENT_ID,
      { grant_type: 'authorization_code', code, redirect_uri: `${t.url}/api/auth/callback`, code_verifier: a.verifier },
      adminClientSecret(t.app.get<OAuth2Config>(OAUTH2_CONFIG)),
    );
    const adminRt = await payload('RefreshToken', res.body.refresh_token);
    const adminGrant = await payload('Grant', adminRt.grantId);
    expect(adminGrant.exp - adminGrant.iat).toBe(ADMIN_ABSOLUTE);
  });

  it('customer refresh-token TTL is clamped to storefront sessionAbsolute', async () => {
    const m = await mobileTokens(customerId);
    const rt = await payload('RefreshToken', m.refresh_token);
    expect(rt.exp - rt.iat).toBe(SF_ABSOLUTE);
  });

  it('disabled customer: authorize gives no code (login prompt) and refresh_token fails', async () => {
    const id = (await t.app.get(CustomerService).createWithIdentifier({ kind: 'email', value: 'gone@x.com' }, true)).id;
    const m = await mobileTokens(id);
    // A live storefront browser session of that customer.
    const c = await startCustomerInteraction(t.url);
    await followToCode(t.url, await finishCustomerLogin(t.url, c, id), c.cookies, cbUrl());

    await t.db.updateTable('auth_customers').set({ status: 'disabled' } as never).where('id', '=', id).execute();

    const again = await startCustomerInteraction(t.url, { cookies: c.cookies });
    expect(again.uid).toBeTruthy();
    const end = await followUntilOutside(t.url, await finishCustomerLogin(t.url, again, id), again.cookies);
    expect(end.pathname).toBe('/account/login');
    expect(end.searchParams.get('code')).toBeNull();

    const r = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: m.refresh_token });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_grant');
  });

  it('syncWebClient then authorize works without restart; unknown redirect → error', async () => {
    const before = new URLSearchParams({ client_id: STOREFRONT_WEB_CLIENT_ID, response_type: 'code', scope: 'openid', redirect_uri: 'https://shop.example/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
    const pre = await fetch(`${t.url}/oauth2/auth?${before}`, { redirect: 'manual' });
    expect(pre.status).toBe(400);
    expect(await pre.json()).toMatchObject({ error: 'invalid_client' });

    await t.app.get(ProviderService).syncWebClient(['https://shop.example/cb']);
    const row = await t.db.selectFrom('auth_oauth_clients').selectAll().where('client_id', '=', STOREFRONT_WEB_CLIENT_ID).executeTakeFirstOrThrow();
    expect((row.metadata as Record<string, unknown>).redirect_uris).toEqual(['https://shop.example/cb']);
    expect((row.metadata as Record<string, unknown>).token_endpoint_auth_method).toBe('none');

    const w = await startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB_CLIENT_ID, redirectUri: 'https://shop.example/cb' });
    expect(w.uid).toBeTruthy();
    const resume = await finishCustomerLogin(t.url, w, customerId);
    const { code } = await followToCode(t.url, resume, w.cookies, 'https://shop.example/cb');
    const res = await tokenRequest(t.url, STOREFRONT_WEB_CLIENT_ID, {
      grant_type: 'authorization_code', code, redirect_uri: 'https://shop.example/cb', code_verifier: w.verifier,
    });
    expect(res.status).toBe(200);

    await expect(
      startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB_CLIENT_ID, redirectUri: 'https://evil.example/cb' }),
    ).rejects.toThrow(/400/);

    // Public browser client: a rotated refresh token keeps the original expiry (no sliding lifetime).
    const rt1 = await payload('RefreshToken', res.body.refresh_token);
    await new Promise((r) => setTimeout(r, 1100));
    const rot = await tokenRequest(t.url, STOREFRONT_WEB_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: res.body.refresh_token });
    expect(rot.status).toBe(200);
    const rt2 = await payload('RefreshToken', rot.body.refresh_token);
    expect(rt2.iat).toBeGreaterThan(rt1.iat);
    expect(rt2.exp).toBe(rt1.exp);

    // A changed list applies at once: the old URI is gone, the new one works.
    await t.app.get(ProviderService).syncWebClient(['https://shop2.example/cb']);
    await expect(
      startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB_CLIENT_ID, redirectUri: 'https://shop.example/cb' }),
    ).rejects.toThrow(/400/);
    expect((await startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB_CLIENT_ID, redirectUri: 'https://shop2.example/cb' })).uid).toBeTruthy();

    // An empty list makes the client unknown again.
    await t.app.get(ProviderService).syncWebClient([]);
    await expect(
      startCustomerInteraction(t.url, { clientId: STOREFRONT_WEB_CLIENT_ID, redirectUri: 'https://shop2.example/cb' }),
    ).rejects.toThrow(/invalid_client/);
  });

  it('the web client metadata is rebuilt from the stored redirect URIs only', async () => {
    await t.app.get(ProviderService).syncWebClient(['https://shop.example/cb']);
    await t.db
      .updateTable('auth_oauth_clients')
      .set({
        metadata: JSON.stringify({
          client_id: STOREFRONT_WEB_CLIENT_ID,
          redirect_uris: ['https://shop.example/cb'],
          token_endpoint_auth_method: 'client_secret_basic',
          client_secret: 'x'.repeat(43),
          scope: 'openid profile email phone offline_access admin',
          grant_types: ['authorization_code', 'refresh_token', 'client_credentials'],
        }),
      } as never)
      .where('client_id', '=', STOREFRONT_WEB_CLIENT_ID)
      .execute();
    const client = await t.app.get(ProviderService).provider.Client.find(STOREFRONT_WEB_CLIENT_ID);
    expect(client.clientAuthMethod).toBe('none');
    expect(client.scope).toBe(CUSTOMER_SCOPES.join(' '));
    expect(client.grantTypes).toEqual(['authorization_code', 'refresh_token']);
    expect(client.redirectUris).toEqual(['https://shop.example/cb']);
    await t.app.get(ProviderService).syncWebClient([]);
  });

  it('admin tokens keep the admin TTL settings, not storefront.ttl', async () => {
    const a = await startInteraction(t.url);
    const resume = await finishAdminLogin(a.uid, a.cookies);
    const { code } = await followToCode(t.url, resume, a.cookies);
    const cfg = t.app.get<OAuth2Config>(OAUTH2_CONFIG);
    const res = await tokenRequest(
      t.url,
      ADMIN_CLIENT_ID,
      { grant_type: 'authorization_code', code, redirect_uri: `${t.url}/api/auth/callback`, code_verifier: a.verifier },
      adminClientSecret(cfg),
    );
    expect(res.status).toBe(200);
    expect(res.body.expires_in).toBe(900);
    expect(decodeJwt(res.body.id_token).sub).toBe(adminId);
  });
});

describe('provider clients (storefront disabled)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({}, { controllers: [TestCustomerLoginController] });
  });
  afterAll(async () => {
    await t?.close();
  });

  it('boot writes no web client row', async () => {
    const row = await t.db.selectFrom('auth_oauth_clients').select('client_id').where('client_id', '=', STOREFRONT_WEB_CLIENT_ID).executeTakeFirst();
    expect(row).toBeUndefined();
  });

  it('no storefront clients; the web client is not findable even after syncWebClient', async () => {
    await t.app.get(ProviderService).syncWebClient(['https://shop.example/cb']);
    for (const [clientId, redirectUri] of [
      [STOREFRONT_CLIENT_ID, `${t.url}/api/customer/auth/callback`],
      [STOREFRONT_MOBILE_CLIENT_ID, MOBILE_CB],
      [STOREFRONT_WEB_CLIENT_ID, 'https://shop.example/cb'],
    ]) {
      await expect(startCustomerInteraction(t.url, { clientId, redirectUri }), clientId).rejects.toThrow(/invalid_client/);
    }
    expect((await startInteraction(t.url)).uid).toBeTruthy();
  });
});
