// End-to-end page actions as examples/my-store uses them (page-actions goal 12 and anti-goals 1 and 3): a
// `place-order` action (signed-in customer, product bound from the page, price re-read from the published product,
// idempotent on the runner's request id) and a `contact-submit` form action (zod input, private entry). The actions
// below are test-only copies of examples/my-store/src/actions/*.action.ts: the test never imports the example.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConflictException } from '@nestjs/common';
import { FixedOtpGenerator } from '@opencloudcms/oauth2';
import { defineContentType, f } from '@opencloudcms/schema';
import { customerLogin } from '../../../oauth2/test/support/customer';
import { loginAs } from '../../../oauth2/test/support/login';
import { ActionError, defineAction, p, PrivateEntriesService, type ActionContext } from '../../src';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';

const productDef = defineContentType({
  id: 'ct_e2eprod',
  apiId: 'product',
  displayName: 'Product',
  fields: {
    name: f.text({ id: 'fld_e2epname', localizable: true }),
    price: f.money({ id: 'fld_e2epprice' }),
    active: f.boolean({ id: 'fld_e2epactive', indexed: true }),
  },
} as any);
const orderDef = defineContentType({
  id: 'ct_e2eordr',
  apiId: 'order',
  displayName: 'Order',
  private: true,
  fields: {
    code: f.text({ id: 'fld_e2eocode', required: true, unique: true }),
    orderStatus: f.text({ id: 'fld_e2eostat', required: true }),
    items: f.json({ id: 'fld_e2eoitems', readOnly: true }),
    total: f.money({ id: 'fld_e2eototal', readOnly: true }),
    customerId: f.text({ id: 'fld_e2eocust', readOnly: true, indexed: true }),
    requestId: f.text({ id: 'fld_e2eoreq', readOnly: true, unique: true }),
  },
} as any);
const contactDef = defineContentType({
  id: 'ct_e2econt',
  apiId: 'contactMessage',
  displayName: 'Contact message',
  private: true,
  fields: {
    name: f.text({ id: 'fld_e2ecname', required: true }),
    email: f.text({ id: 'fld_e2ecmail', required: true }),
    message: f.longText({ id: 'fld_e2ecmsg', required: true }),
    customerId: f.text({ id: 'fld_e2eccust', readOnly: true, indexed: true }),
  },
} as any);

type Money = { amount: number; currency: string };
type OrderRow = { documentId: string; code: string; total: Money; customerId: string; requestId: string };
const view = (o: OrderRow) => ({ code: o.code, total: o.total });

/** The caller's order made by request `requestId`, if any (orders are private: filter by owner yourself). */
async function orderOf(ctx: ActionContext): Promise<OrderRow | undefined> {
  const { data } = await ctx.private.list('order', { filter: { requestId: ctx.requestId, customerId: ctx.customer!.id }, limit: 1 });
  return data[0] as unknown as OrderRow | undefined;
}

let seq = 0;
const actions = [
  defineAction('place-order', {
    label: { 'en-US': 'Place order', 'vi-VN': 'Đặt hàng' },
    params: { productId: p.entryRef('product', { required: true }), qty: p.number({ min: 1, max: 99, default: 1 }) },
    requireCustomer: true,
    rateLimit: { perCustomer: 100, perIp: 1000, windowSec: 60 },
    run: async ({ params }, ctx) => {
      // Idempotent on the runner's request id: a retry of the same click answers the order it already made.
      const existing = await orderOf(ctx);
      if (existing) return view(existing);
      const { data } = await ctx.entries.list('product', { status: 'published', filter: { 'documentId[in]': params.productId }, limit: 1 });
      const product = data[0] as { price?: Money | null; active?: boolean | null } | undefined;
      if (!product || product.active === false || !product.price) throw new ActionError('product_unavailable', 'Not available');
      const total = { amount: product.price.amount * params.qty, currency: product.price.currency };
      try {
        const { data: order } = await ctx.private.create('order', {
          code: `T-${++seq}-${randomUUID().slice(0, 6)}`,
          orderStatus: 'pending',
          items: [{ productId: params.productId, quantity: params.qty, price: product.price }],
          total,
          customerId: ctx.customer!.id,
          requestId: ctx.requestId,
        });
        return view(order as unknown as OrderRow);
      } catch (e) {
        // The same request id raced in at the same time: the other call made the order.
        if (e instanceof ConflictException) {
          const again = await orderOf(ctx);
          if (again) return view(again);
          throw new ActionError('duplicate_request', 'This request was already used');
        }
        throw e;
      }
    },
  }),
  defineAction('contact-submit', {
    label: { 'en-US': 'Send contact message', 'vi-VN': 'Gửi liên hệ' },
    input: z.object({
      name: z.string().trim().min(1).max(100),
      email: z.string().trim().email().max(200),
      message: z.string().trim().min(1).max(2000),
    }),
    rateLimit: { perIp: 1000, windowSec: 60 },
    run: async ({ input }, ctx) => {
      await ctx.private.create('contactMessage', { ...input, ...(ctx.customer ? { customerId: ctx.customer.id } : {}) });
      return { ok: true };
    },
  }),
];

describe('page actions end to end (my-store flows)', () => {
  let t: CoreTestApp;
  let adminCookie = '';
  let shopper = { cookie: '', id: '' };
  let other = { cookie: '', id: '' };
  let shirtId = '';

  const admin = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${t.baseUrl}${path}`, {
      method,
      headers: { cookie: adminCookie, origin: t.url, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const act = async (name: string, body: Record<string, unknown> = {}, cookie = '') => {
    const res = await fetch(`${t.baseUrl}/api/actions/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ id: randomUUID(), ...body }),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  const signIn = async (email: string) => {
    const login = await customerLogin(t, email, { name: email });
    const cookie = `oc_customer=${login.sessionCookie}`;
    const me = await fetch(`${t.baseUrl}/api/customer/auth/me`, { headers: { cookie } });
    expect(me.status).toBe(200);
    return { cookie, id: ((await me.json()) as { id: string }).id };
  };
  const ordersOf = async (customerId: string) =>
    (await t.app.get(PrivateEntriesService).list('order', { filter: { customerId }, limit: 100 })).data as unknown as OrderRow[];

  beforeAll(async () => {
    t = await createCoreTestApp({
      auth: {
        storefront: { enabled: true, otp: { perIpPerHour: 1000, perIdentifierPerHour: 1000, resendSec: 1 } },
        rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } },
      } as any,
      otp: { generator: new FixedOtpGenerator('123456'), senders: { sms: { send: async () => {} }, email: { send: async () => {} } } },
      actions,
    });
    const setup = await fetch(`${t.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    adminCookie = `oc_session=${(await loginAs(t, 'admin@example.com', PW)).sessionCookie}`;
    for (const def of [productDef, orderDef, contactDef]) {
      const r = await admin('POST', '/api/admin/content-types', { definition: def });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const shirt = await admin('POST', '/api/admin/content/product', { name: 'Shirt', price: { amount: 250000, currency: 'VND' }, active: true });
    expect(shirt.status, JSON.stringify(shirt.body)).toBeLessThan(300);
    shirtId = shirt.body.data.documentId;
    expect((await admin('POST', `/api/admin/content/product/${shirtId}/publish`)).status).toBeLessThan(300);
    // A draft price that must never reach an order (only the published one counts).
    expect((await admin('PATCH', `/api/admin/content/product/${shirtId}`, { price: { amount: 1, currency: 'VND' } })).status).toBeLessThan(300);

    shopper = await signIn('shopper@example.com');
    other = await signIn('other@example.com');
  }, 120_000);
  afterAll(async () => {
    await t?.close();
  });

  it('signed-out run → 401 unauthenticated with signIn', async () => {
    const res = await act('place-order', { params: { productId: shirtId } });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
    expect(res.body.signIn).toBe('/account/login');
    expect(await ordersOf(shopper.id)).toHaveLength(0);
  });

  it('signed-in run creates a private order owned by the customer, priced from the published product', async () => {
    const res = await act('place-order', { params: { productId: shirtId, qty: 2 } }, shopper.cookie);
    expect(res.status, res.text).toBe(200);
    expect(res.body.result.total).toEqual({ amount: 500000, currency: 'VND' });
    const mine = await ordersOf(shopper.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ code: res.body.result.code, customerId: shopper.id });
    expect(await ordersOf(other.id)).toHaveLength(0);
    // Private: never served by the public content API.
    expect((await fetch(`${t.baseUrl}/api/content/order`)).status).toBe(404);
  });

  it('price in params is ignored: unknown param → 422, total from the published product', async () => {
    const before = (await ordersOf(shopper.id)).length;
    const tampered = await act('place-order', { params: { productId: shirtId, price: 1, customerId: other.id } }, shopper.cookie);
    expect(tampered.status).toBe(422);
    expect(tampered.body.error.code).toBe('validation_failed');
    expect(tampered.body.error.issues).toContainEqual(expect.objectContaining({ path: ['params', 'price'] }));
    expect(tampered.body.error.issues).toContainEqual(expect.objectContaining({ path: ['params', 'customerId'] }));
    expect(await ordersOf(shopper.id)).toHaveLength(before);
    const honest = await act('place-order', { params: { productId: shirtId } }, shopper.cookie);
    expect(honest.status, honest.text).toBe(200);
    expect(honest.body.result.total).toEqual({ amount: 250000, currency: 'VND' });
  });

  it('same req.id twice creates one order', async () => {
    const id = randomUUID();
    const before = (await ordersOf(shopper.id)).length;
    const first = await act('place-order', { id, params: { productId: shirtId } }, shopper.cookie);
    const second = await act('place-order', { id, params: { productId: shirtId } }, shopper.cookie);
    expect(first.status, first.text).toBe(200);
    expect(second.status, second.text).toBe(200);
    expect(second.body.result.code).toBe(first.body.result.code);
    expect(await ordersOf(shopper.id)).toHaveLength(before + 1);
  });

  it('same req.id sent twice at once creates one order', async () => {
    const id = randomUUID();
    const before = (await ordersOf(shopper.id)).length;
    const [a, b] = await Promise.all([
      act('place-order', { id, params: { productId: shirtId } }, shopper.cookie),
      act('place-order', { id, params: { productId: shirtId } }, shopper.cookie),
    ]);
    expect(a.status, a.text).toBe(200);
    expect(b.status, b.text).toBe(200);
    expect(b.body.result.code).toBe(a.body.result.code);
    expect(await ordersOf(shopper.id)).toHaveLength(before + 1);
  });

  it("another customer's request id never answers that customer's order", async () => {
    const id = randomUUID();
    const mine = await act('place-order', { id, params: { productId: shirtId } }, shopper.cookie);
    expect(mine.status, mine.text).toBe(200);
    const theirs = await act('place-order', { id, params: { productId: shirtId } }, other.cookie);
    expect(theirs.status).toBe(422);
    expect(theirs.body.error.code).toBe('duplicate_request');
    expect(theirs.text).not.toContain(mine.body.result.code);
  });

  it('contact action with a bad email → 422 issue on [input, email]; a good one stores a private message', async () => {
    const bad = await act('contact-submit', { input: { name: 'An', email: 'not-an-email', message: 'Hi' } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('validation_failed');
    expect(bad.body.error.issues).toContainEqual(expect.objectContaining({ path: ['input', 'email'] }));
    const good = await act('contact-submit', { input: { name: 'An', email: 'an@example.com', message: 'Hi' } });
    expect(good.status, good.text).toBe(200);
    const { data } = await t.app.get(PrivateEntriesService).list('contactMessage', { limit: 10 });
    expect(data).toEqual([expect.objectContaining({ name: 'An', email: 'an@example.com', message: 'Hi' })]);
  });
});
