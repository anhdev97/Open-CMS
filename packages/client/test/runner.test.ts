// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, defineActionClient, errorMessage, ActionRunner } from '../src/index';
import type { ActionClientDefinition, ApiError, UiAdapter } from '../src/index';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const alice = { id: 'c1', name: 'Alice', identifiers: [] };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const manifest = {
  actions: [
    { name: 'place-order', params: [], requireCustomer: true },
    { name: 'contact', params: [], hasInput: true },
    { name: 'ping', params: [] },
    { name: 'safe', params: [], previewSafe: true },
  ],
};

type Post = { url: string; body: Record<string, unknown> };
type Responder = (name: string, body: Record<string, unknown>) => Response | Promise<Response>;

function setup(o: { respond?: Responder; actions?: ActionClientDefinition[]; customer?: typeof alice | null; ui?: UiAdapter } = {}) {
  const posts: Post[] = [];
  const gets: string[] = [];
  const respond: Responder = o.respond ?? (() => json(200, { ok: true, result: { done: true } }));
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') gets.push(url);
    if (url.endsWith('/api/actions/manifest')) return json(200, manifest);
    if (url.endsWith('/api/customer/auth/logout')) {
      posts.push({ url, body: {} });
      return json(200, { redirectTo: '/bye' });
    }
    const m = /\/api\/actions\/([^/?]+)$/.exec(url);
    if (m && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      posts.push({ url, body });
      return respond(decodeURIComponent(m[1]), body);
    }
    return json(404, { error: { code: 'http_404', message: 'x' } });
  }) as unknown as typeof globalThis.fetch;
  const client = createClient({ fetch });
  const ui = o.ui ?? { toast: vi.fn(), confirm: vi.fn(async () => true), openOverlay: vi.fn(), closeOverlay: vi.fn(), navigate: vi.fn(), refresh: vi.fn() };
  const getCustomer = vi.fn(async () => (o.customer === undefined ? alice : o.customer));
  const onAuthChange = vi.fn();
  const runner = new ActionRunner({ client, actions: o.actions ?? [], signInPath: '/account/login', ui, getCustomer, onAuthChange });
  return { runner, client, posts, gets, ui, getCustomer, onAuthChange, fetch };
}

function button(): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = 'Go';
  document.body.append(b);
  return b;
}

function form(reset?: string): HTMLFormElement {
  const f = document.createElement('form');
  if (reset !== undefined) f.setAttribute('data-reset-on-success', reset);
  f.innerHTML = '<input name="email" value=""><input name="name" value=""><button type="submit">Send</button>';
  document.body.append(f);
  return f;
}

function record(el: EventTarget) {
  const events: { name: string; phase: string; ok?: boolean; code?: string }[] = [];
  el.addEventListener('opencloudcms:action', (e) => events.push({ ...(e as CustomEvent).detail }));
  return events;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  assign = vi.fn();
  vi.stubGlobal('location', { assign, reload: vi.fn(), pathname: '/cart', search: '?a=1', origin: 'https://shop.test', href: 'https://shop.test/cart?a=1' });
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('client.actions', () => {
  it('run posts { id, params, input, page } and returns result', async () => {
    const { client, posts } = setup();
    const r = await client.actions.run('contact', { params: { a: 1 }, input: { email: 'x@y.z' }, page: { documentId: 'd1', locale: 'en' } });
    expect(r).toEqual({ done: true });
    expect(posts[0].url).toBe('/api/actions/contact');
    expect(posts[0].body).toMatchObject({ params: { a: 1 }, input: { email: 'x@y.z' }, page: { documentId: 'd1', locale: 'en' } });
    expect(posts[0].body.id).toMatch(UUID_RE);
  });

  it('manifest is cached 60 s per client', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const { client, gets } = setup();
    expect(await client.actions.manifest()).toEqual(manifest);
    await client.actions.manifest();
    expect(gets.filter((u) => u.endsWith('/manifest'))).toHaveLength(1);
    now.mockReturnValue(1_000_000 + 61_000);
    await client.actions.manifest();
    expect(gets.filter((u) => u.endsWith('/manifest'))).toHaveLength(2);
  });
});

describe('ActionRunner', () => {
  it('second trigger while pending is ignored', async () => {
    const gate = deferred<Response>();
    const { runner, posts } = setup({ respond: () => gate.promise });
    const b = button();
    const first = runner.run(b, { name: 'ping', params: {} });
    const second = runner.run(b, { name: 'ping', params: {} });
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(await second).toEqual({ ok: false });
    gate.resolve(json(200, { ok: true, result: 1 }));
    expect(await first).toEqual({ ok: true, result: 1 });
    expect(posts).toHaveLength(1);
    expect(b.disabled).toBe(false);
    expect(b.hasAttribute('aria-busy')).toBe(false);
  });

  it('401 from server redirects to sign-in', async () => {
    const { runner, ui, posts } = setup({ respond: () => json(401, { error: { code: 'unauthenticated', message: 'Sign in' }, signIn: '/account/login' }) });
    const r = await runner.run(button(), { name: 'ping', params: {} });
    expect(posts).toHaveLength(1);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('unauthenticated');
    expect(ui.navigate).toHaveBeenCalledWith(`/account/login?returnTo=${encodeURIComponent('/cart?a=1')}`);
    expect(assign).not.toHaveBeenCalled();
    expect(ui.toast).not.toHaveBeenCalled();
  });

  it('401 from server prefers the server signIn path (configured loginPath) over signInPath', async () => {
    const { runner, ui } = setup({ respond: () => json(401, { error: { code: 'unauthenticated', message: 'Sign in' }, signIn: '/members/sign-in' }) });
    const r = await runner.run(button(), { name: 'ping', params: {} });
    expect((r.error?.details as { signIn?: string } | undefined)?.signIn).toBe('/members/sign-in');
    expect(ui.navigate).toHaveBeenCalledWith(`/members/sign-in?returnTo=${encodeURIComponent('/cart?a=1')}`);
  });

  it('401 with an unsafe server signIn path falls back to signInPath', async () => {
    const { runner, ui } = setup({ respond: () => json(401, { error: { code: 'unauthenticated', message: 'Sign in' }, signIn: '//evil.com/login' }) });
    await runner.run(button(), { name: 'ping', params: {} });
    expect(ui.navigate).toHaveBeenCalledWith(`/account/login?returnTo=${encodeURIComponent('/cart?a=1')}`);
  });

  it('401 path events: trigger, pending, error{unauthenticated}, settled', async () => {
    const { runner } = setup({ respond: () => json(401, { error: { code: 'unauthenticated', message: 'x' }, signIn: '/account/login' }) });
    const b = button();
    const events = record(b);
    await runner.run(b, { name: 'ping', params: {} });
    expect(events).toEqual([
      { name: 'ping', phase: 'trigger' },
      { name: 'ping', phase: 'pending' },
      { name: 'ping', phase: 'error', ok: false, code: 'unauthenticated' },
      { name: 'ping', phase: 'settled', ok: false, code: 'unauthenticated' },
    ]);
  });

  it('sign-in navigation falls back to location.assign without a UiAdapter navigate', async () => {
    const { runner } = setup({ ui: {}, respond: () => json(401, { error: { code: 'unauthenticated', message: 'x' } }) });
    await runner.run(button(), { name: 'ping', params: {} });
    expect(assign).toHaveBeenCalledWith(`/account/login?returnTo=${encodeURIComponent('/cart?a=1')}`);
  });

  it('opens the sign-in overlay instead of navigating when the page has one', async () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-ocms-overlay', 'sign-in');
    document.body.append(dialog);
    const { runner, ui, posts } = setup({ customer: null });
    await runner.run(button(), { name: 'place-order', params: {} });
    expect(posts).toHaveLength(0);
    expect(ui.openOverlay).toHaveBeenCalledWith('sign-in');
    expect(ui.navigate).not.toHaveBeenCalled();
    const r401 = setup({ respond: () => json(401, { error: { code: 'unauthenticated', message: 'x' } }) });
    await r401.runner.run(button(), { name: 'ping', params: {} });
    expect(r401.ui.openOverlay).toHaveBeenCalledWith('sign-in');
    expect(r401.ui.navigate).not.toHaveBeenCalled();
  });

  it('double-trigger guard holds during the async manifest, customer and confirm steps', async () => {
    const m = deferred<Response>();
    const c = deferred<typeof alice | null>();
    const ok = deferred<boolean>();
    let manifestCalls = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/actions/manifest')) {
        manifestCalls++;
        return m.promise;
      }
      if (init?.method === 'POST') return json(200, { ok: true, result: 1 });
      return json(404, {});
    }) as unknown as typeof globalThis.fetch;
    const client = createClient({ fetch });
    const confirm = vi.fn(() => ok.promise);
    const runner = new ActionRunner({
      client,
      actions: [defineActionClient('place-order', { beforeRun: async (req, u) => ((await u.confirm('?')) ? req : false) })],
      signInPath: '/account/login',
      ui: { confirm, navigate: vi.fn() },
      getCustomer: () => c.promise,
      onAuthChange: vi.fn(),
    });
    const b = button();
    const first = runner.run(b, { name: 'place-order', params: {} });
    expect(await runner.run(b, { name: 'place-order', params: {} })).toEqual({ ok: false }); // during manifest
    m.resolve(json(200, manifest));
    await vi.waitFor(() => expect(manifestCalls).toBe(1));
    await Promise.resolve();
    expect(await runner.run(b, { name: 'place-order', params: {} })).toEqual({ ok: false }); // during getCustomer
    c.resolve(alice);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(await runner.run(b, { name: 'place-order', params: {} })).toEqual({ ok: false }); // during confirm
    ok.resolve(true);
    expect(await first).toEqual({ ok: true, result: 1 });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((x) => (x[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);
  });

  it('auth gate: requireCustomer and signed out → sign-in, no POST', async () => {
    const { runner, posts, getCustomer, ui } = setup({ customer: null });
    const navigate = ui.navigate;
    const b = button();
    const events = record(b);
    const r = await runner.run(b, { name: 'place-order', params: {} });
    expect(r.ok).toBe(false);
    expect(getCustomer).toHaveBeenCalled();
    expect(posts).toHaveLength(0);
    expect(r.error?.code).toBe('unauthenticated');
    expect(navigate).toHaveBeenCalledWith(`/account/login?returnTo=${encodeURIComponent('/cart?a=1')}`);
    expect(events.map((e) => e.phase)).toEqual(['trigger', 'settled']);
  });

  it('auth gate: actions without requireCustomer do not ask for the customer', async () => {
    const { runner, posts, getCustomer } = setup({ customer: null });
    await runner.run(button(), { name: 'ping', params: {} });
    expect(getCustomer).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
  });

  it('beforeRun returning false → no fetch and settled event', async () => {
    const { runner, posts } = setup({ actions: [defineActionClient('ping', { beforeRun: () => false })] });
    const b = button();
    const events = record(b);
    const r = await runner.run(b, { name: 'ping', params: {} });
    expect(r).toEqual({ ok: false });
    expect(posts).toHaveLength(0);
    expect(events.map((e) => e.phase)).toEqual(['trigger', 'settled']);
    expect(b.disabled).toBe(false);
  });

  it('beforeRun may replace the request (confirm through ui)', async () => {
    const before = vi.fn(async (req, ui) => ((await ui.confirm('Sure?')) ? { ...req, params: { qty: 2 } } : false));
    const { runner, posts, ui } = setup({ actions: [defineActionClient('ping', { beforeRun: before })] });
    await runner.run(button(), { name: 'ping', params: { qty: 1 } });
    expect(ui.confirm).toHaveBeenCalledWith('Sure?');
    expect(before.mock.calls[0][0]).toMatchObject({ name: 'ping', params: { qty: 1 } });
    expect(before.mock.calls[0][0].id).toMatch(UUID_RE);
    expect(posts[0].body.params).toEqual({ qty: 2 });
    expect(posts[0].body.id).toBe(before.mock.calls[0][0].id);
  });

  it('client onSuccess replaces the default (no toast)', async () => {
    const onSuccess = vi.fn();
    const { runner, ui } = setup({ actions: [defineActionClient('contact', { onSuccess })] });
    const f = form();
    (f.elements.namedItem('email') as HTMLInputElement).value = 'a@b.c';
    const r = await runner.run(f, { name: 'contact', params: {}, input: { email: 'a@b.c' }, form: f });
    expect(r).toEqual({ ok: true, result: { done: true } });
    expect(onSuccess).toHaveBeenCalledWith({ done: true }, expect.objectContaining({ toast: expect.any(Function), defaultBehaviour: expect.any(Function) }));
    expect(ui.toast).not.toHaveBeenCalled();
    expect((f.elements.namedItem('email') as HTMLInputElement).value).toBe('a@b.c');
  });

  it('default success: form reset + success toast; buttons: nothing', async () => {
    const { runner, ui } = setup();
    const f = form();
    (f.elements.namedItem('email') as HTMLInputElement).value = 'a@b.c';
    await runner.run(f, { name: 'contact', params: {}, input: { email: 'a@b.c' }, form: f });
    expect((f.elements.namedItem('email') as HTMLInputElement).value).toBe('');
    expect(ui.toast).toHaveBeenCalledWith(expect.any(String), 'success');
    (ui.toast as ReturnType<typeof vi.fn>).mockClear();
    await runner.run(button(), { name: 'ping', params: {} });
    expect(ui.toast).not.toHaveBeenCalled();
  });

  it('default success keeps the form when data-reset-on-success="false"', async () => {
    const { runner } = setup();
    const f = form('false');
    (f.elements.namedItem('email') as HTMLInputElement).value = 'a@b.c';
    await runner.run(f, { name: 'contact', params: {}, input: {}, form: f });
    expect((f.elements.namedItem('email') as HTMLInputElement).value).toBe('a@b.c');
  });

  it("default on 422 sets field errors for ['input','email'] and toasts errorMessage", async () => {
    let fail = true;
    const { runner, ui } = setup({
      respond: () =>
        fail
          ? json(422, { error: { code: 'validation_failed', message: 'Invalid', issues: [{ path: ['input', 'email'], message: 'Invalid email' }, { path: ['params', 'x'], message: 'bad' }] } })
          : json(200, { ok: true, result: null }),
    });
    const f = form();
    const r = await runner.run(f, { name: 'contact', params: {}, input: { email: 'nope' }, form: f });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('validation_failed');
    const email = f.elements.namedItem('email') as HTMLInputElement;
    expect(email.getAttribute('aria-invalid')).toBe('true');
    const msg = f.querySelector('[data-ocms-error-for="email"]');
    expect(msg?.textContent).toBe('Invalid email');
    expect(email.nextElementSibling).toBe(msg);
    expect((f.elements.namedItem('name') as HTMLInputElement).hasAttribute('aria-invalid')).toBe(false);
    expect(ui.toast).toHaveBeenCalledWith(errorMessage(r.error), 'error');
    // The next run clears the previous errors.
    fail = false;
    await runner.run(f, { name: 'contact', params: {}, input: { email: 'a@b.c' }, form: f });
    expect(email.hasAttribute('aria-invalid')).toBe(false);
    expect(f.querySelector('[data-ocms-error-for="email"]')?.textContent ?? '').toBe('');
  });

  it('existing [data-ocms-error-for] element is reused', async () => {
    const { runner } = setup({ respond: () => json(422, { error: { code: 'validation_failed', message: 'x', issues: [{ path: ['input', 'email'], message: 'Bad' }] } }) });
    const f = form();
    const slot = document.createElement('span');
    slot.setAttribute('data-ocms-error-for', 'email');
    f.prepend(slot);
    await runner.run(f, { name: 'contact', params: {}, input: {}, form: f });
    expect(f.querySelectorAll('[data-ocms-error-for="email"]')).toHaveLength(1);
    expect(slot.textContent).toBe('Bad');
  });

  it('onError hook replaces the default; ui.defaultBehaviour() runs it', async () => {
    const seen: ApiError[] = [];
    const { runner, ui } = setup({
      respond: () => json(422, { error: { code: 'out_of_stock', message: 'x' } }),
      actions: [defineActionClient('ping', { onError: (err, u) => { seen.push(err); if (err.code !== 'out_of_stock') u.defaultBehaviour(); } })],
    });
    await runner.run(button(), { name: 'ping', params: {} });
    expect(seen[0].code).toBe('out_of_stock');
    expect(ui.toast).not.toHaveBeenCalled();

    const r2 = setup({
      respond: () => json(500, { error: { code: 'action_failed', message: 'x' } }),
      actions: [defineActionClient('ping', { onError: (_e, u) => u.defaultBehaviour() })],
    });
    await r2.runner.run(button(), { name: 'ping', params: {} });
    expect(r2.ui.toast).toHaveBeenCalledWith(errorMessage('action_failed'), 'error');
  });

  it('events fired in order trigger, pending, success|error, settled', async () => {
    const ok = setup();
    const b = button();
    const events = record(document.body); // bubbles
    await ok.runner.run(b, { name: 'ping', params: {} });
    expect(events).toEqual([
      { name: 'ping', phase: 'trigger' },
      { name: 'ping', phase: 'pending' },
      { name: 'ping', phase: 'success', ok: true },
      { name: 'ping', phase: 'settled', ok: true },
    ]);
    events.length = 0;
    const bad = setup({ respond: () => json(500, { error: { code: 'action_failed', message: 'x' } }) });
    await bad.runner.run(b, { name: 'ping', params: {} });
    expect(events).toEqual([
      { name: 'ping', phase: 'trigger' },
      { name: 'ping', phase: 'pending' },
      { name: 'ping', phase: 'error', ok: false, code: 'action_failed' },
      { name: 'ping', phase: 'settled', ok: false, code: 'action_failed' },
    ]);
  });

  it('req.id is a UUID, new for each trigger', async () => {
    const { runner, posts } = setup();
    const b = button();
    await runner.run(b, { name: 'ping', params: {} });
    await runner.run(b, { name: 'ping', params: {} });
    expect(posts[0].body.id).toMatch(UUID_RE);
    expect(posts[1].body.id).toMatch(UUID_RE);
    expect(posts[0].body.id).not.toBe(posts[1].body.id);
  });

  it('a throwing beforeRun emits error (action_failed) before settled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { runner, posts } = setup({ actions: [defineActionClient('ping', { beforeRun: () => { throw new Error('nope'); } })] });
    const b = button();
    const events = record(b);
    const r = await runner.run(b, { name: 'ping', params: {} });
    expect(r.ok).toBe(false);
    expect(posts).toHaveLength(0);
    expect(events).toEqual([
      { name: 'ping', phase: 'trigger' },
      { name: 'ping', phase: 'error', ok: false, code: 'action_failed' },
      { name: 'ping', phase: 'settled', ok: false, code: 'action_failed' },
    ]);
    expect(b.disabled).toBe(false);
  });

  it('a throwing hook still settles and re-enables the trigger', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { runner } = setup({ actions: [defineActionClient('ping', { onSuccess: () => { throw new Error('boom'); } })] });
    const b = button();
    const events = record(b);
    const r = await runner.run(b, { name: 'ping', params: {} });
    expect(r.ok).toBe(true);
    expect(events.at(-1)?.phase).toBe('settled');
    expect(b.disabled).toBe(false);
    expect(err).toHaveBeenCalled();
  });

  it('default toast renders .ocms-toast with data-tone when no UiAdapter toast is given', async () => {
    const { runner } = setup({ ui: {}, respond: () => json(500, { error: { code: 'action_failed', message: 'x' } }) });
    await runner.run(button(), { name: 'ping', params: {} });
    const t = document.querySelector('.ocms-toast');
    expect(t?.getAttribute('data-tone')).toBe('error');
    expect(t?.textContent).toBe(errorMessage('action_failed'));
  });

  it('ui overlay ops call the adapter (setUi overrides)', async () => {
    const open = vi.fn();
    const { runner } = setup({ actions: [defineActionClient('ping', { onSuccess: (_r, u) => { u.openOverlay('cart'); u.closeOverlay(); } })] });
    const close = vi.fn();
    const undo = runner.setUi({ openOverlay: open, closeOverlay: close });
    await runner.run(button(), { name: 'ping', params: {} });
    expect(open).toHaveBeenCalledWith('cart');
    expect(close).toHaveBeenCalledWith(undefined);
    undo();
    await runner.run(button(), { name: 'ping', params: {} });
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('built-in actions', () => {
  it('sign-out built-in posts logout and refreshes customer', async () => {
    const { runner, posts, onAuthChange, ui } = setup();
    const r = await runner.run(button(), { name: 'sign-out', params: {} });
    expect(r.ok).toBe(true);
    expect(posts.map((p) => p.url)).toEqual(['/api/customer/auth/logout']);
    expect(onAuthChange).toHaveBeenCalledTimes(1);
    expect(ui.navigate).toHaveBeenCalledWith('/');
  });

  it('sign-out with a client onSuccess does not navigate', async () => {
    const onSuccess = vi.fn();
    const { runner, onAuthChange, ui } = setup({ actions: [defineActionClient('sign-out', { onSuccess })] });
    await runner.run(button(), { name: 'sign-out', params: {} });
    expect(onAuthChange).toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledWith({ redirectTo: '/bye' }, expect.anything());
    expect(ui.navigate).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('sign-in built-in starts the BFF sign-in with the current path; no POST', async () => {
    const { runner, posts, gets } = setup();
    const r = await runner.run(button(), { name: 'sign-in', params: {} });
    expect(r.ok).toBe(true);
    expect(posts).toHaveLength(0);
    expect(gets).toHaveLength(0);
    expect(assign).toHaveBeenCalledWith(`/api/customer/auth/login?returnTo=${encodeURIComponent('/cart?a=1')}`);
  });

  it('navigate-back calls history.back()', async () => {
    const back = vi.spyOn(history, 'back').mockImplementation(() => {});
    const { runner, posts } = setup();
    await runner.run(button(), { name: 'navigate-back', params: {} });
    expect(back).toHaveBeenCalled();
    expect(posts).toHaveLength(0);
  });
});

describe('draft preview (page-actions goal 11)', () => {
  it('preview: a non-previewSafe action is not sent; a toast says so', async () => {
    const { runner, posts, ui } = setup();
    const b = button();
    const events = record(b);
    const out = await runner.run(b, { name: 'ping', params: {}, preview: true });
    expect(out.ok).toBe(false);
    expect(posts).toHaveLength(0);
    expect(ui.toast).toHaveBeenCalledWith('Actions are disabled in preview', 'info');
    expect(events.map((e) => e.phase)).toEqual(['trigger', 'settled']);
    expect(events[1].code).toBe('preview_disabled');
  });

  it('preview: a previewSafe action runs for real', async () => {
    const { runner, posts, ui } = setup();
    const out = await runner.run(button(), { name: 'safe', params: {}, preview: true });
    expect(out.ok).toBe(true);
    expect(posts).toHaveLength(1);
    expect(ui.toast).not.toHaveBeenCalledWith('Actions are disabled in preview', 'info');
  });

  it('preview: client-only built-ins run, sign-out does not', async () => {
    const { runner, posts } = setup();
    history.back = vi.fn();
    expect((await runner.run(button(), { name: 'navigate-back', params: {}, preview: true })).ok).toBe(true);
    expect(history.back).toHaveBeenCalled();
    expect((await runner.run(button(), { name: 'sign-out', params: {}, preview: true })).ok).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it('preview: an unreadable manifest blocks the action (fail closed)', async () => {
    const { runner, posts, client } = setup();
    vi.spyOn(client.actions, 'manifest').mockRejectedValue(new Error('down'));
    expect((await runner.run(button(), { name: 'safe', params: {}, preview: true })).ok).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it('runner-level preview (setPreview): every run is a preview run, also without the per-call flag', async () => {
    const { runner, posts, ui } = setup();
    expect(runner.isPreview()).toBe(false);
    const undo = runner.setPreview(true);
    expect(runner.isPreview()).toBe(true);
    expect((await runner.run(null, { name: 'ping', params: {} })).ok).toBe(false);
    expect(posts).toHaveLength(0);
    expect(ui.toast).toHaveBeenCalledWith('Actions are disabled in preview', 'info');
    expect((await runner.run(null, { name: 'safe', params: {} })).ok).toBe(true);
    expect(posts).toHaveLength(1);
    undo();
    expect(runner.isPreview()).toBe(false);
    expect((await runner.run(null, { name: 'ping', params: {} })).ok).toBe(true);
    expect(posts).toHaveLength(2);
  });

  it('runner-level preview is held per key: on while any holder holds it', async () => {
    const { runner } = setup();
    const a = {};
    const b = {};
    const undoA = runner.setPreview(true, a);
    runner.setPreview(true, a); // idempotent for the same key
    const undoB = runner.setPreview(true, b);
    undoA();
    expect(runner.isPreview()).toBe(true);
    undoB();
    expect(runner.isPreview()).toBe(false);
    runner.setPreview(true, a);
    runner.setPreview(false, a);
    expect(runner.isPreview()).toBe(false);
  });

  it('the preview flag is never sent to the server', async () => {
    const { runner, posts } = setup();
    await runner.run(button(), { name: 'safe', params: {}, preview: true });
    expect(posts[0].body).not.toHaveProperty('preview');
  });
});
