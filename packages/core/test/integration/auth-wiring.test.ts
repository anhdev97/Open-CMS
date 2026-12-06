import { AUTH_HOOKS, FixedOtpGenerator, OTP_OPTIONS, ConsoleOtpSender, RandomOtpGenerator, defineAuthHooks } from '@opencloudcms/oauth2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loginAs } from '../../../oauth2/test/support/login';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';
const EMAIL = 'admin@example.com';

describe('OAuth2Module wired into OpenCloudCmsModule', () => {
  let t: CoreTestApp;
  let cookie: string;

  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${t.baseUrl}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>) } });

  beforeAll(async () => {
    t = await createCoreTestApp();
    const setup = await call('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: EMAIL, name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    const login = await loginAs(t, EMAIL, PW);
    expect(login.sessionCookie).toBeTruthy();
    cookie = `oc_session=${login.sessionCookie}`;
  }, 60_000);

  afterAll(async () => {
    await t?.close();
  });

  it('rejects admin APIs without a session', async () => {
    const res = await call('/api/admin/content-types');
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('unauthenticated');
  });

  it('serves admin APIs to a logged-in Super Admin', async () => {
    const res = await call('/api/admin/content-types', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [] });
  });

  it('keeps the delivery API public', async () => {
    const res = await call('/api/content/unknown');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('not_found');
  });

  it('answers an invalid content type definition with 400 and issues', async () => {
    const res = await call('/api/admin/content-types', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ definition: { id: 'x', apiId: 'Not Valid', fields: [] } }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(Array.isArray(body.error.issues)).toBe(true);
    expect(body.error.issues.length).toBeGreaterThan(0);
  });

  it('refuses to start on a database with pending migrations', async () => {
    const err = await createCoreTestApp({ migrate: false }).then(
      async (x) => {
        await x.close();
        return undefined;
      },
      (e: Error) => e,
    );
    expect(err).toBeDefined();
    expect(err!.message).toContain('opencloudcms migrate:up');
    expect(err!.message).not.toContain('relation');
  }, 60_000);
});

describe('customer auth options through core', () => {
  it('passes authHooks and otp to the auth module', async () => {
    const hooks = defineAuthHooks({});
    const generator = new FixedOtpGenerator('424242');
    const t = await createCoreTestApp({ authHooks: [hooks], otp: { generator, senders: { sms: new ConsoleOtpSender() } } });
    try {
      expect(t.app.get(AUTH_HOOKS, { strict: false })).toEqual([hooks]);
      expect(t.app.get(OTP_OPTIONS, { strict: false }).generator).toBe(generator);
    } finally {
      await t.close();
    }
  }, 60_000);

  it('re-exports the customer auth API from core', async () => {
    const core = await import('../../src');
    for (const name of ['defineAuthHooks', 'AuthHookError', 'RandomOtpGenerator', 'FixedOtpGenerator', 'ConsoleOtpSender', 'CustomerAuth', 'CurrentCustomer', 'CustomerAuthenticator', 'CorsOriginsService']) {
      expect(core, name).toHaveProperty(name);
    }
  });

  const prod = { NODE_ENV: 'production' };
  const storefront = { storefront: { enabled: true } };

  it('refuses to start in production with FixedOtpGenerator and the storefront enabled', async () => {
    const err = await createCoreTestApp({ env: prod, auth: storefront, otp: { generator: new FixedOtpGenerator('111111') } }).then(
      async (x) => {
        await x.close();
        return undefined;
      },
      (e: Error) => e,
    );
    expect(err?.message).toContain('FixedOtpGenerator must not be used in production');
  }, 60_000);

  it('refuses to start in production when an enabled kind has no sender', async () => {
    const err = await createCoreTestApp({ env: prod, auth: storefront, otp: { generator: new RandomOtpGenerator() } }).then(
      async (x) => {
        await x.close();
        return undefined;
      },
      (e: Error) => e,
    );
    expect(err?.message).toContain('has no sender');
  }, 60_000);

  it('starts in production when the generator is random and every enabled kind has a real sender', async () => {
    const sender = { send: async () => {} };
    const t = await createCoreTestApp({ env: prod, auth: storefront, otp: { senders: { sms: sender, email: sender } } });
    await t.close();
  }, 60_000);
});
