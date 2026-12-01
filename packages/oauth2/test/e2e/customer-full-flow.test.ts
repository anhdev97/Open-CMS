import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STOREFRONT_CLIENT_ID, STOREFRONT_MOBILE_CLIENT_ID } from '../../src/constants';
import type { AuthHooks } from '../../src/customers/auth-hooks';
import { CurrentCustomer, CustomerAuth, type RequestCustomer } from '../../src/guard/customer-auth.decorator';
import { FixedOtpGenerator } from '../../src/otp/otp.types';
import { createTestApp, type TestApp } from '../support/app';
import {
  customerInteractionPost,
  customerLogin,
  startCustomerInteraction,
  tokenRequest,
} from '../support/customer';
import { followToCode } from '../support/interaction';

const MOBILE_CB = 'com.mystore.app:/oauth/callback';
const PHONE = '0912345678';
const PW = 'a long storefront password';

interface Order {
  code: string;
  customerId: string;
  items: { productId: string; qty: number }[];
}

/**
 * Stand-in for a project's `/api/store/orders` (examples/my-store's StoreModule): private entries owned by the
 * signed-in customer. The owner always comes from `@CurrentCustomer()`, never from the body.
 */
@CustomerAuth()
@Controller('api/store-e2e/orders')
class OrdersProbeController {
  static readonly rows: Order[] = [];

  @Post()
  create(@CurrentCustomer() c: RequestCustomer, @Body() body: { items: Order['items']; customerId?: string }): Order {
    const order: Order = { code: `T-${randomUUID().slice(0, 8)}`, customerId: c.id, items: body.items };
    OrdersProbeController.rows.push(order);
    return order;
  }

  @Get()
  list(@CurrentCustomer() c: RequestCustomer): { data: Order[] } {
    return { data: OrdersProbeController.rows.filter((o) => o.customerId === c.id) };
  }

  @Get(':code')
  one(@CurrentCustomer() c: RequestCustomer, @Param('code') code: string): Order {
    const order = OrdersProbeController.rows.find((o) => o.code === code && o.customerId === c.id);
    if (!order) throw new NotFoundException();
    return order;
  }
}

describe('e2e: customer OTP sign-up by phone → BFF session → own orders → sign out → mobile bearer', () => {
  let t: TestApp;
  const hooks = {
    afterSignUp: vi.fn<NonNullable<AuthHooks['afterSignUp']>>(),
    afterSignIn: vi.fn<NonNullable<AuthHooks['afterSignIn']>>(),
    afterSignOut: vi.fn<NonNullable<AuthHooks['afterSignOut']>>(),
  };

  beforeAll(async () => {
    t = await createTestApp(
      {},
      {
        auth: { storefront: { enabled: true, mobile: { redirectUris: [MOBILE_CB] } } },
        controllers: [OrdersProbeController],
        authHooks: [hooks],
        otp: {
          generator: new FixedOtpGenerator('123456'),
          senders: { sms: { send: async () => {} }, email: { send: async () => {} } },
        },
      },
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  const json = (cookie: string, extra: Record<string, string> = {}) => ({
    'content-type': 'application/json',
    cookie: `oc_customer=${cookie}`,
    origin: t.url,
    ...extra,
  });

  it('walks the whole chain', async () => {
    // Sign-in methods are public: a login page shows only what is on (defaults: both kinds, both methods).
    const methods = await fetch(`${t.url}/api/customer/auth/methods`);
    expect(await methods.json()).toEqual({ email: { otp: true, password: true }, phone: { otp: true, password: true } });

    // 1. OTP sign-up by phone through the site's BFF: an unknown phone creates the customer.
    const site = await customerLogin(t, PHONE, { returnTo: '/account', name: 'Lan' });
    expect(site.finalLocation).toBe('/account');
    expect(site.sessionCookie).toBeTruthy();
    const cookie = site.sessionCookie!;
    expect(hooks.afterSignUp).toHaveBeenCalledTimes(1);
    expect(hooks.afterSignIn.mock.calls[0]![1]).toMatchObject({ method: 'otp', clientId: STOREFRONT_CLIENT_ID });

    const me = await fetch(`${t.url}/api/customer/auth/me`, { headers: { cookie: `oc_customer=${cookie}` } });
    expect(me.status).toBe(200);
    const customer = (await me.json()) as { id: string; name: string; identifiers: unknown[] };
    expect(customer).toMatchObject({ name: 'Lan', identifiers: [{ kind: 'phone', value: '+84912345678', verified: true }] });

    // 2. A private entry for the customer through a @CustomerAuth route; a forged owner in the body is ignored.
    const created = await fetch(`${t.url}/api/store-e2e/orders`, {
      method: 'POST',
      headers: json(cookie),
      body: JSON.stringify({ items: [{ productId: 'p1', qty: 2 }], customerId: 'someone-else' }),
    });
    expect(created.status).toBe(201);
    const order = (await created.json()) as Order;
    expect(order.customerId).toBe(customer.id);

    // Another customer's order is never listed nor readable.
    OrdersProbeController.rows.push({ code: 'T-other', customerId: randomUUID(), items: [] });

    // 3. List own orders.
    const list = await fetch(`${t.url}/api/store-e2e/orders`, { headers: { cookie: `oc_customer=${cookie}` } });
    expect(((await list.json()) as { data: Order[] }).data.map((o) => o.code)).toEqual([order.code]);
    expect((await fetch(`${t.url}/api/store-e2e/orders/T-other`, { headers: { cookie: `oc_customer=${cookie}` } })).status).toBe(404);

    // The customer sets a password (none yet: no current password needed).
    const setPw = await fetch(`${t.url}/api/customer/account/password`, {
      method: 'POST',
      headers: json(cookie),
      body: JSON.stringify({ newPassword: PW }),
    });
    expect(setPw.status).toBe(204);

    // 4. Sign out: the cookie no longer works anywhere.
    const out = await fetch(`${t.url}/api/customer/auth/logout`, { method: 'POST', headers: json(cookie) });
    expect(out.status).toBe(200);
    expect(await out.json()).toEqual({ redirectTo: '/' });
    expect(hooks.afterSignOut).toHaveBeenCalledTimes(1);
    expect((await fetch(`${t.url}/api/customer/auth/me`, { headers: { cookie: `oc_customer=${cookie}` } })).status).toBe(401);
    expect((await fetch(`${t.url}/api/store-e2e/orders`, { headers: { cookie: `oc_customer=${cookie}` } })).status).toBe(401);

    // 5. Mobile app: authorization code + PKCE, password sign-in with another spelling of the same phone.
    const mobile = await startCustomerInteraction(t.url, { clientId: STOREFRONT_MOBILE_CLIENT_ID, redirectUri: MOBILE_CB });
    const signIn = await customerInteractionPost(t.url, mobile, 'password', { identifier: '+84 912 345 678', password: PW });
    expect(signIn.status).toBe(200);
    const { code } = await followToCode(t.url, new URL(signIn.body.redirectTo, t.url).toString(), mobile.cookies, MOBILE_CB);
    const tokens = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, {
      grant_type: 'authorization_code', code, redirect_uri: MOBILE_CB, code_verifier: mobile.verifier,
    });
    expect(tokens.status).toBe(200);
    expect(tokens.body.refresh_token).toBeTypeOf('string');
    expect(hooks.afterSignUp).toHaveBeenCalledTimes(1); // same customer, no second sign-up
    expect(hooks.afterSignIn.mock.calls.at(-1)![1]).toMatchObject({ method: 'password', clientId: STOREFRONT_MOBILE_CLIENT_ID });

    const bearer = { authorization: `Bearer ${tokens.body.access_token}` };
    const viaBearer = await fetch(`${t.url}/api/store-e2e/orders`, { headers: bearer });
    expect(viaBearer.status).toBe(200);
    expect(((await viaBearer.json()) as { data: Order[] }).data.map((o) => o.code)).toEqual([order.code]);
    // Bearer writes need no Origin (no cookie involved).
    const second = await fetch(`${t.url}/api/store-e2e/orders`, {
      method: 'POST',
      headers: { ...bearer, 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ productId: 'p2', qty: 1 }] }),
    });
    expect(second.status).toBe(201);
    expect(((await second.json()) as Order).customerId).toBe(customer.id);

    // Refresh works; signing out with the bearer revokes the grant.
    const refreshed = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token });
    expect(refreshed.status).toBe(200);
    const bearer2 = { authorization: `Bearer ${refreshed.body.access_token}` };
    const mobileOut = await fetch(`${t.url}/api/customer/auth/logout`, { method: 'POST', headers: bearer2 });
    expect(mobileOut.status).toBe(200);
    expect((await fetch(`${t.url}/api/store-e2e/orders`, { headers: bearer2 })).status).toBe(401);
    const again = await tokenRequest(t.url, STOREFRONT_MOBILE_CLIENT_ID, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token });
    expect(again.status).toBe(400);
  });
});
