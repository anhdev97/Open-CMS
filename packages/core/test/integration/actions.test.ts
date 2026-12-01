import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FixedOtpGenerator } from '@opencloudcms/oauth2';
import { defineContentType, f } from '@opencloudcms/schema';
import { customerLogin } from '../../../oauth2/test/support/customer';
import { loginAs } from '../../../oauth2/test/support/login';
import { ActionError, defineAction, defineHooks, p, type HookActor } from '../../src';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';

const productDef = defineContentType({
  id: 'ct_acprod',
  apiId: 'product',
  displayName: 'Product',
  fields: { title: f.text({ id: 'fld_acptit' }) },
} as any);
const orderDef = defineContentType({
  id: 'ct_acordr',
  apiId: 'order',
  displayName: 'Order',
  private: true,
  fields: { note: f.text({ id: 'fld_acnote' }) },
} as any);

const actorsSeen: HookActor[] = [];

const actions = [
  defineAction('echo', {
    label: { 'en-US': 'Echo', 'vi-VN': 'Lặp lại' },
    params: {
      text: p.text({ max: 10 }),
      qty: p.number({ min: 1, max: 5, default: 1 }),
      product: p.entryRef('product'),
      color: p.select(['red', 'blue']),
      gift: p.boolean(),
      target: p.overlay(),
      next: p.url(),
    },
    run: ({ params }, ctx) => ({ params, customer: ctx.customer, requestId: ctx.requestId, locale: ctx.locale }),
  }),
  defineAction('place', {
    label: { 'en-US': 'Place' },
    requireCustomer: true,
    previewSafe: true,
    input: z.object({ note: z.string().max(20) }),
    run: async ({ input }, ctx) => {
      const created = await ctx.private.create('order', { note: input.note });
      return { customerId: ctx.customer?.id, orderId: created.data.documentId };
    },
  }),
  defineAction('refuse', {
    label: { 'en-US': 'Refuse' },
    run: () => {
      throw new ActionError('out_of_stock', 'Out of stock', [{ path: ['input', 'qty'], message: 'Too many' }]);
    },
  }),
  defineAction('boom', {
    label: { 'en-US': 'Boom' },
    run: () => {
      throw new Error('secret');
    },
  }),
  defineAction('huge', { label: { 'en-US': 'Huge' }, run: () => ({ blob: 'x'.repeat(70_000) }) }),
  defineAction('limited', {
    label: { 'en-US': 'Limited' },
    rateLimit: { perIp: 2, windowSec: 60 },
    run: () => 'ok',
  }),
];

describe('server actions', () => {
  let t: CoreTestApp;
  let adminCookie = '';
  let customerCookie = '';
  let customerId = '';
  let publishedId = '';
  let draftId = '';

  const admin = async (path: string, body?: unknown) => {
    const res = await fetch(`${t.baseUrl}${path}`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: t.url, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const act = async (name: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    const res = await fetch(`${t.baseUrl}/api/actions/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url, ...headers },
      body: JSON.stringify({ id: randomUUID(), ...body }),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
  };

  beforeAll(async () => {
    t = await createCoreTestApp({
      auth: {
        storefront: { enabled: true, otp: { perIpPerHour: 1000, perIdentifierPerHour: 1000, resendSec: 1 } },
        rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } },
      } as any,
      otp: { generator: new FixedOtpGenerator('123456'), senders: { sms: { send: async () => {} }, email: { send: async () => {} } } },
      hooks: [defineHooks('order', { beforeCreate: (data, ctx) => (actorsSeen.push(ctx.actor), data) })],
      actions,
    });
    const setup = await fetch(`${t.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    adminCookie = `oc_session=${(await loginAs(t, 'admin@example.com', PW)).sessionCookie}`;
    for (const def of [productDef, orderDef]) {
      const r = await admin('/api/admin/content-types', { definition: def });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const pub = await admin('/api/admin/content/product', { title: 'Shirt' });
    publishedId = pub.body.data.documentId;
    expect((await admin(`/api/admin/content/product/${publishedId}/publish`)).status).toBeLessThan(300);
    draftId = (await admin('/api/admin/content/product', { title: 'Draft only' })).body.data.documentId;

    const login = await customerLogin(t, 'shopper@example.com', { name: 'Shopper' });
    expect(login.sessionCookie).toBeTruthy();
    customerCookie = `oc_customer=${login.sessionCookie}`;
    const me = await fetch(`${t.baseUrl}/api/customer/auth/me`, { headers: { cookie: customerCookie } });
    expect(me.status).toBe(200);
    customerId = ((await me.json()) as any).id;
  }, 120_000);
  afterAll(async () => {
    await t?.close();
  });

  it('GET /api/actions/manifest lists the actions without their code', async () => {
    const res = await fetch(`${t.baseUrl}/api/actions/manifest`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    const text = await res.text();
    const body = JSON.parse(text);
    const echo = body.actions.find((a: any) => a.name === 'echo');
    expect(echo).toMatchObject({ name: 'echo', label: { 'en-US': 'Echo', 'vi-VN': 'Lặp lại' }, hasInput: false, requireCustomer: false, previewSafe: false });
    expect(echo.params).toContainEqual(expect.objectContaining({ name: 'product', kind: 'entryRef', apiId: 'product', required: false }));
    expect(echo.params).toContainEqual(expect.objectContaining({ name: 'color', kind: 'select', options: ['red', 'blue'] }));
    expect(echo.params).toContainEqual(expect.objectContaining({ name: 'qty', kind: 'number', min: 1, max: 5, default: 1 }));
    expect(body.actions.find((a: any) => a.name === 'place')).toMatchObject({ hasInput: true, requireCustomer: true, previewSafe: true });
    expect(text).not.toContain('run');
    expect(text).not.toContain('secret');
  });

  it('/api/actions/** gets the customer CORS scope', async () => {
    expect((await admin('/api/admin/cors-origins', { origin: 'https://shop.example', allowCustomer: true })).status).toBe(201);
    const pre = await fetch(`${t.baseUrl}/api/actions/echo`, {
      method: 'OPTIONS',
      headers: { origin: 'https://shop.example', 'access-control-request-method': 'POST' },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://shop.example');
    expect(pre.headers.get('access-control-allow-credentials')).toBeNull();
    const manifest = await fetch(`${t.baseUrl}/api/actions/manifest`, { headers: { origin: 'https://shop.example' } });
    expect(manifest.headers.get('access-control-allow-origin')).toBe('https://shop.example');
    const other = await fetch(`${t.baseUrl}/api/actions/echo`, { method: 'OPTIONS', headers: { origin: 'https://other.example' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('an invalid bearer token counts as no customer (no 401 for an optional-customer action)', async () => {
    const res = await act('echo', {}, { authorization: 'Bearer not-a-real-token', origin: '' });
    expect(res.status, res.text).toBe(200);
    expect(res.body.result.customer).toBeNull();
  });

  it('unknown action → 404 unknown_action', async () => {
    const res = await act('nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('unknown_action');
  });

  it('runs with validated params (defaults applied) and no customer', async () => {
    const res = await act('echo', { params: { text: 'hi', product: publishedId, color: 'red', gift: true, target: 'cart', next: '/thanks' } });
    expect(res.status, res.text).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.result.params).toEqual({ text: 'hi', qty: 1, product: publishedId, color: 'red', gift: true, target: 'cart', next: '/thanks' });
    expect(res.body.result.customer).toBeNull();
    expect(res.body.result.locale).toBe('en-US');
  });

  it('unknown params keys → 422 with issues path [params, evil]', async () => {
    const res = await act('echo', { params: { text: 'hi', evil: 1 } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_failed');
    expect(res.body.error.issues).toContainEqual(expect.objectContaining({ path: ['params', 'evil'] }));
  });

  it('invalid param values → 422 per param', async () => {
    for (const [params, name] of [
      [{ text: 'x'.repeat(11) }, 'text'],
      [{ qty: 9 }, 'qty'],
      [{ qty: '2' }, 'qty'],
      [{ color: 'green' }, 'color'],
      [{ gift: 'yes' }, 'gift'],
      [{ target: 'Bad Name' }, 'target'],
      [{ next: '//evil.com' }, 'next'],
      [{ next: 'http://evil.com' }, 'next'],
      [{ product: 'not-a-uuid' }, 'product'],
      [{ product: randomUUID() }, 'product'],
    ] as const) {
      const res = await act('echo', { params });
      expect(res.status, `${name}: ${res.text}`).toBe(422);
      expect(res.body.error.issues).toContainEqual(expect.objectContaining({ path: ['params', name] }));
    }
  });

  it('entryRef of a draft-only entry → 422', async () => {
    const res = await act('echo', { params: { product: draftId } });
    expect(res.status).toBe(422);
    expect(res.body.error.issues).toContainEqual(expect.objectContaining({ path: ['params', 'product'] }));
  });

  it('missing or malformed request id → 422', async () => {
    const res = await fetch(`${t.baseUrl}/api/actions/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ params: {} }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error.issues).toContainEqual(expect.objectContaining({ path: ['id'] }));
  });

  it('requireCustomer without a session → 401 unauthenticated with signIn', async () => {
    const res = await act('place', { input: { note: 'hi' } });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
    expect(res.body.signIn).toBe('/account/login');
  });

  it('an admin oc_session alone does not count as a customer', async () => {
    const res = await act('place', { input: { note: 'hi' } }, { cookie: adminCookie });
    expect(res.status).toBe(401);
    const echo = await act('echo', {}, { cookie: adminCookie });
    expect(echo.body.result.customer).toBeNull();
  });

  it('with a customer cookie: ctx.customer is set and ctx.private writes as the customer', async () => {
    actorsSeen.length = 0;
    const res = await act('place', { input: { note: 'hi' } }, { cookie: customerCookie });
    expect(res.status, res.text).toBe(200);
    expect(res.body.result.customerId).toBe(customerId);
    expect(actorsSeen).toEqual([{ kind: 'customer', id: customerId }]);
  });

  it('a customer cookie from a foreign Origin → 403', async () => {
    const res = await act('place', { input: { note: 'hi' } }, { cookie: customerCookie, origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('invalid input → 422 with issues path [input, field]', async () => {
    const res = await act('place', { input: { note: 'x'.repeat(30) } }, { cookie: customerCookie });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('validation_failed');
    expect(res.body.error.issues).toContainEqual(expect.objectContaining({ path: ['input', 'note'] }));
  });

  it('ActionError → 422 with its code, message and issues', async () => {
    const res = await act('refuse');
    expect(res.status).toBe(422);
    expect(res.body.error).toEqual({ code: 'out_of_stock', message: 'Out of stock', issues: [{ path: ['input', 'qty'], message: 'Too many' }] });
  });

  it('a thrown Error → 500 action_failed without its message', async () => {
    const res = await act('boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('action_failed');
    expect(res.text).not.toContain('secret');
  });

  it('a result over 64 KB → 500 action_failed', async () => {
    const res = await act('huge');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('action_failed');
  });

  it('rate limit → 429 rate_limited with Retry-After', async () => {
    expect((await act('limited')).status).toBe(200);
    expect((await act('limited')).status).toBe(200);
    const res = await act('limited');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('rate_limited');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('server actions at boot', () => {
  it('refuses a reserved built-in name', async () => {
    const err = await createCoreTestApp({ actions: [defineAction('sign-in', { label: { 'en-US': 'x' }, run: () => null })] }).then(
      async (t) => (await t.close(), undefined),
      (e: Error) => e,
    );
    expect(err?.message).toContain('reserved');
  }, 60_000);

  it('refuses duplicate names', async () => {
    const a = defineAction('dup', { label: { 'en-US': 'x' }, run: () => null });
    const err = await createCoreTestApp({ actions: [a, a] }).then(
      async (t) => (await t.close(), undefined),
      (e: Error) => e,
    );
    expect(err?.message).toContain('dup');
  }, 60_000);

  it('refuses an entryRef to a private type', async () => {
    const err = await createCoreTestApp({
      contentTypes: [orderDef],
      actions: [defineAction('peek', { label: { 'en-US': 'x' }, params: { order: p.entryRef('order') }, run: () => null })],
    }).then(
      async (t) => (await t.close(), undefined),
      (e: Error) => e,
    );
    expect(err?.message).toContain('private');
  }, 60_000);

  it('defineAction refuses an invalid name', () => {
    expect(() => defineAction('Bad_Name', { label: { 'en-US': 'x' }, run: () => null })).toThrow();
  });
});
