// Page actions (spec goals 4, 11): publishing a page and saving a composed block check `run` actions against the
// server's action manifest (unknown names, params), as unknown blocks are checked. Built-ins always pass.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineAction, p } from '../../src';
import { loginAs } from '../../../oauth2/test/support/login';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';
const ADMIN = '/api/admin/content/opencloudcmsPage';
const UUID = '0b6f4c1e-8a7d-4f43-9a52-1f0c2d3e4f50';

const actions = [
  defineAction('add-to-cart', {
    label: { 'en-US': 'Add to cart' },
    params: { qty: p.number({ min: 1, max: 5, required: true }), product: p.entryRef('product') },
    run: () => null,
  }),
];

/** A page whose Button (a `b.action()` field) runs `action`; one inside a nested slot too. */
const page = (action: unknown) => ({
  format: 'puck',
  formatVersion: 1,
  data: {
    root: {},
    content: [
      { type: 'Heading', props: { id: 'h1', slot: [{ type: 'Button', props: { id: 'b1', label: 'Buy', action } }] } },
    ],
  },
});

describe('run actions on publish', () => {
  let t: CoreTestApp;
  let cookie = '';
  let n = 0;

  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${t.baseUrl}${path}`, {
      ...init,
      headers: { cookie, 'content-type': 'application/json', origin: t.url, ...(init.headers as object) },
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const create = async (action: unknown) => {
    const r = await call(`${ADMIN}?locale=en-US`, { method: 'POST', body: JSON.stringify({ title: `P${++n}`, path: `/p-${n}`, content: page(action) }) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data.documentId as string;
  };
  const publish = (id: string, body?: unknown) =>
    call(`${ADMIN}/${id}/publish`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  beforeAll(async () => {
    t = await createCoreTestApp({
      actions,
      locales: ['en-US'],
      pages: { blocks: [{ name: 'Heading', version: 1 }, { name: 'Button', version: 1 }] },
    });
    const setup = await fetch(`${t.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    cookie = `oc_session=${(await loginAs(t, 'admin@example.com', PW)).sessionCookie}`;
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  it('a page using an unknown action -> 422 unknown_action (names in issues); force publishes it', async () => {
    const id = await create({ type: 'run', name: 'nope' });
    const r = await publish(id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('unknown_action');
    expect(r.body.error.issues).toEqual([{ path: ['nope'], message: '1' }]);
    expect((await publish(id, { force: true })).status).toBe(200);
  });

  it('a page using a valid action (and the current-entry binding) publishes', async () => {
    expect((await publish(await create({ type: 'run', name: 'add-to-cart', params: { qty: 2, product: UUID } }))).status).toBe(200);
    expect((await publish(await create({ type: 'run', name: 'add-to-cart', params: { qty: 1, product: '@entry' } }))).status).toBe(200);
  });

  it('built-in actions publish; overlay and scroll actions are untouched', async () => {
    for (const name of ['sign-in', 'sign-out', 'navigate-back']) expect((await publish(await create({ type: 'run', name }))).status).toBe(200);
    expect((await publish(await create({ type: 'overlay', op: 'open', target: 'menu' }))).status).toBe(200);
  });

  it('bad params -> 422 invalid_action_params with issue paths; force publishes it', async () => {
    const id = await create({ type: 'run', name: 'add-to-cart', params: { qty: 9, product: 'abc', extra: 1 } });
    const r = await publish(id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('invalid_action_params');
    expect(r.body.error.issues.map((i: { path: unknown[] }) => i.path.slice(-2).join('.')).sort()).toEqual(['params.extra', 'params.product', 'params.qty']);
    expect((await publish(id, { force: true })).status).toBe(200);
  });

  it('saving a composed block checks its run actions against the manifest (built-ins pass)', async () => {
    const spec = (action: unknown) => ({
      id: 'blk_buyme01', name: 'BuyMe', label: { 'en-US': 'Buy me' }, category: 'Shop', version: 1, fields: {},
      tree: { el: 'Box', children: [{ el: 'Button', props: { action }, bind: { label: { from: 'const', value: 'Buy' } } }] },
    });
    const put = (action: unknown) => call('/api/admin/blocks/BuyMe', { method: 'PUT', body: JSON.stringify({ spec: spec(action) }) });
    const bad = await put({ type: 'run', name: 'nope' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.issues).toContainEqual({ path: ['tree', 'children', 0, 'props', 'action', 'name'], message: 'unknown_action' });
    expect((await put({ type: 'run', name: 'add-to-cart' })).status).toBe(422);
    const ok = await put({ type: 'run', name: 'add-to-cart', params: { qty: 1 } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await put({ type: 'run', name: 'sign-out' })).status).toBe(200);
  });
});
