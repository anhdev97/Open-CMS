// @vitest-environment jsdom
// Block runtime of page actions (page-actions goals 5, 6, 8, 11): `run` on every trigger path, the `Form` element,
// editor and draft-preview modes, and overlay/scroll buttons unchanged.
import React, { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenCloudCmsProvider, createClient, useAction } from '@opencloudcms/client';
import type { ButtonAction, ComposedBlockSpec, ComposedNode } from '@opencloudcms/schema';
import { ActionButton, ActionScope, Form, closeAllOverlays, collectFormInput } from '../../blocks/src/client';
import { Button, Image } from '../../blocks/src/ui/content';
import { Box, Card } from '../../blocks/src/ui/layout';
import { coreBlocks, defineComposedBlock } from '../../blocks/src';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
void React;

const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
proto.showModal = function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
proto.close = function (this: HTMLDialogElement) {
  if (!this.hasAttribute('open')) return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Manifest = { name: string; params: unknown[]; previewSafe?: boolean }[];
let posts: { url: string; body: Record<string, unknown> }[];
let manifest: Manifest;
let answer: () => Response;
let fetchMock: ReturnType<typeof vi.fn>;

function makeClient() {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split('?')[0];
    if (url.endsWith('/api/actions/manifest')) return json(200, { actions: manifest });
    if (url.endsWith('/api/customer/auth/me')) return json(401, { error: { code: 'unauthenticated', message: 'x' } });
    if ((init?.method ?? 'GET') === 'POST' && url.includes('/api/actions/')) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      return answer();
    }
    return json(404, { error: { code: 'not_found', message: url } });
  });
  return createClient({ baseUrl: 'https://shop.test', fetch: fetchMock as unknown as typeof fetch, locale: 'en-US' });
}

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  posts = [];
  manifest = [
    { name: 'add-to-cart', params: [{ name: 'productId', kind: 'text', required: true }] },
    { name: 'contact-submit', params: [] },
    { name: 'safe-ping', params: [], previewSafe: true },
  ];
  answer = () => json(200, { ok: true, result: { done: true } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  act(() => closeAllOverlays());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const PAGE = { documentId: '11111111-1111-4111-8111-111111111111', locale: 'en-US' };

/** Mounts `ui` inside the SDK provider (unless `provider: false`) and an ActionScope. */
async function mount(ui: ReactNode, o: { provider?: boolean; mode?: 'live' | 'preview' | 'editor' | null; labels?: Record<string, string> } = {}) {
  const scoped = o.mode === null ? ui : <ActionScope mode={o.mode ?? 'live'} page={PAGE} labels={o.labels}>{ui}</ActionScope>;
  const client = makeClient();
  const tree = o.provider === false ? scoped : <OpenCloudCmsProvider client={client} initialCustomer={null}>{scoped}</OpenCloudCmsProvider>;
  await act(async () => root.render(tree));
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
  await flush();
};

const RUN: ButtonAction = { type: 'run', name: 'add-to-cart', params: { productId: 'p1' } };

describe('overlay and scroll actions are unchanged', () => {
  // Markup captured from the implementation before page actions (Task 12 baseline), byte for byte.
  const BASELINE = [
    '<button type="button" id="b1" class="c" aria-label="Open">x</button>',
    '<button type="button">Top</button>',
    '<button type="button" class="inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background bg-primary text-primary-foreground hover:bg-primary/90 h-9 px-4 py-2">Cart</button>',
    '<button type="button" class="block overflow-hidden cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background w-full text-left"><img src="/a.png" alt="A" loading="lazy" class="w-full object-cover h-auto"/></button>',
    '<button type="button" class="block w-full text-left cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background py-8">in</button>',
    '<button type="button" class="w-full text-left cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background flex flex-col gap-4 overflow-hidden rounded-xl text-card-foreground shadow-xs border bg-card p-6">in</button>',
  ];
  const nodes = () => [
    <ActionButton action={{ type: 'overlay', op: 'open', target: 'cart' }} id="b1" className="c" aria-label="Open">x</ActionButton>,
    <ActionButton action={{ type: 'scroll', target: 'top' }}>Top</ActionButton>,
    <Button label="Cart" href={null} action={{ type: 'overlay', op: 'toggle', target: 'cart' }} />,
    <Image src="/a.png" alt="A" action={{ type: 'overlay', op: 'close' }} />,
    <Box action={{ type: 'scroll', target: 'faq' }}>in</Box>,
    <Card action={{ type: 'overlay', op: 'open', target: 'x' }}>in</Card>,
  ];

  it('server markup is byte-identical, with and without the provider and scope', () => {
    expect(nodes().map((n) => renderToStaticMarkup(n))).toEqual(BASELINE);
    const scoped = nodes().map((n) =>
      renderToStaticMarkup(
        <OpenCloudCmsProvider client={makeClient()} initialCustomer={null}>
          <ActionScope mode="preview" page={PAGE}>{n}</ActionScope>
        </OpenCloudCmsProvider>,
      ),
    );
    expect(scoped).toEqual(BASELINE);
  });

  it('click behaviour: overlay opens, scroll scrolls; nothing is fetched', async () => {
    const scroll = vi.fn();
    await mount(
      <>
        <ActionButton action={{ type: 'overlay', op: 'open', target: 'cart' }}>Open</ActionButton>
        <ActionButton action={{ type: 'scroll', target: 'faq' }}>Faq</ActionButton>
        <div id="faq" />
        <dialog data-ocms-overlay="cart" />
      </>,
    );
    (document.getElementById('faq') as HTMLElement).scrollIntoView = scroll;
    const [open, faq] = Array.from(container.querySelectorAll('button'));
    await click(open);
    expect(document.querySelector('dialog')!.hasAttribute('open')).toBe(true);
    await click(faq);
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('run on every trigger path', () => {
  const expectPosted = () => {
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('https://shop.test/api/actions/add-to-cart');
    expect(posts[0].body).toMatchObject({ params: { productId: 'p1' }, page: PAGE });
    expect(typeof posts[0].body.id).toBe('string');
  };

  it('Button posts with params and page', async () => {
    await mount(<Button label="Add" href={null} action={RUN} />);
    const btn = container.querySelector('button')!;
    expect(btn.getAttribute('type')).toBe('button');
    await click(btn);
    expectPosted();
  });

  it('Image posts', async () => {
    await mount(<Image src="/a.png" alt="A" action={RUN} />);
    await click(container.querySelector('button'));
    expectPosted();
  });

  it('Box posts', async () => {
    await mount(<Box action={RUN}>in</Box>);
    await click(container.querySelector('button'));
    expectPosted();
  });

  it('Card posts', async () => {
    await mount(<Card action={RUN}>in</Card>);
    await click(container.querySelector('button'));
    expectPosted();
  });

  it('a code block b.action() field (core Button block) posts', async () => {
    const def = coreBlocks.find((d) => d.name === 'Button')!;
    const out = def.render({ label: 'Add', link: null, variant: 'default', size: 'default', action: RUN } as never) as ReactNode;
    await mount(out);
    await click(container.querySelector('button'));
    expectPosted();
  });

  it('dispatches opencloudcms:action events on the trigger', async () => {
    const phases: string[] = [];
    document.addEventListener('opencloudcms:action', (e) => phases.push((e as CustomEvent).detail.phase));
    await mount(<Button label="Add" href={null} action={RUN} />);
    await click(container.querySelector('button'));
    expect(phases).toEqual(['trigger', 'pending', 'success', 'settled']);
  });

  it('without a provider the trigger is inert: no throw, no fetch', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mount(<Button label="Add" href={null} action={RUN} />, { provider: false });
    await click(container.querySelector('button'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});

// ── Form ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const spec = (children: ComposedNode[], formProps: Record<string, unknown> = {}): ComposedBlockSpec => ({
  id: 'blk_form01',
  name: 'ContactForm',
  label: { 'en-US': 'Contact form' },
  category: 'marketing',
  version: 1,
  fields: {},
  tree: { el: 'Form', props: { action: { type: 'run', name: 'contact-submit' }, ...formProps }, children },
});
const submit: ComposedNode = { el: 'Button', props: { submit: true, label: 'Send' } };
const renderForm = (children: ComposedNode[], formProps?: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  defineComposedBlock(spec([...children, submit], formProps)).render({ _locale: 'en-US', ...extra } as never) as ReactNode;

describe('Form', () => {
  it('renders a form with a submit button and a noscript hint', () => {
    const html = renderToStaticMarkup(renderForm([{ el: 'Input', props: { name: 'email', type: 'email' } }]));
    expect(html).toMatch(/^<form[^>]* method="post"/);
    expect(html).toContain('data-reset-on-success="true"');
    expect(html).toMatch(/<button type="submit"[^>]*>Send<\/button>/);
    expect(html).toContain('<noscript>');
  });

  it('resetOnSuccess false is rendered for the runner', () => {
    const html = renderToStaticMarkup(renderForm([], { resetOnSuccess: false }));
    expect(html).toContain('data-reset-on-success="false"');
  });

  it('collects typed input: number, boolean checkbox, valued checkbox, switch, repeated names → array, empty omitted', async () => {
    await mount(
      renderForm([
        { el: 'Input', props: { name: 'email', type: 'email' } },
        { el: 'Input', props: { name: 'qty', type: 'number' } },
        { el: 'Input', props: { name: 'note' } },
        { el: 'Checkbox', props: { name: 'agree' } },
        { el: 'Checkbox', props: { name: 'newsletter', value: 'weekly' } },
        { el: 'Checkbox', props: { name: 'unticked', value: 'x' } },
        { el: 'Switch', props: { name: 'gift' } },
        { el: 'Checkbox', props: { name: 'tags', value: 'a' } },
        { el: 'Checkbox', props: { name: 'tags', value: 'b' } },
        { el: 'Checkbox', props: { name: 'tags', value: 'c' } },
        { el: 'Radio', props: { name: 'size', options: [{ value: 's', label: 'S' }, { value: 'm', label: 'M' }] } },
        { el: 'Select', props: { name: 'country', options: [{ value: 'vn', label: 'VN' }, { value: 'us', label: 'US' }] } },
      ]),
    );
    const q = <T extends Element>(s: string) => container.querySelector<T>(s)!;
    q<HTMLInputElement>('input[name=email]').value = 'a@b.co';
    q<HTMLInputElement>('input[name=qty]').value = '3';
    q<HTMLInputElement>('input[name=agree]').checked = true;
    q<HTMLInputElement>('input[name=newsletter]').checked = true;
    q<HTMLInputElement>('input[name=gift]').checked = false;
    q<HTMLInputElement>('input[name=tags][value=a]').checked = true;
    q<HTMLInputElement>('input[name=tags][value=c]').checked = true;
    q<HTMLInputElement>('input[name=size][value=m]').checked = true;
    q<HTMLSelectElement>('select[name=country]').value = 'us';
    await click(q('button[type=submit]'));
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('https://shop.test/api/actions/contact-submit');
    expect(posts[0].body.input).toEqual({
      email: 'a@b.co',
      qty: 3,
      agree: true,
      newsletter: 'weekly',
      gift: false,
      tags: ['a', 'c'],
      size: 'm',
      country: 'us',
    });
    expect(posts[0].body.page).toEqual(PAGE);
  });

  it('skips controls disabled through a disabled fieldset (:disabled), like a native submission', () => {
    const form = document.createElement('form');
    form.innerHTML = `
      <input name="kept" value="yes">
      <input name="off" value="x" disabled>
      <fieldset disabled><input name="inFieldset" value="secret"><select name="pick"><option value="a" selected>A</option></select></fieldset>
      <fieldset disabled><legend><input name="inLegend" value="ok"></legend></fieldset>`;
    document.body.appendChild(form);
    try {
      expect(collectFormInput(form)).toEqual({ kept: 'yes', inLegend: 'ok' });
    } finally {
      form.remove();
    }
  });

  it('native validation runs first: an invalid form posts nothing', async () => {
    await mount(renderForm([{ el: 'Input', props: { name: 'email', type: 'email', required: true } }]));
    await click(container.querySelector('button[type=submit]'));
    expect(posts).toHaveLength(0);
    (container.querySelector('input[name=email]') as HTMLInputElement).value = 'not-an-email';
    await click(container.querySelector('button[type=submit]'));
    expect(posts).toHaveLength(0);
  });

  it('a 422 shows the field error next to email (aria-invalid + message)', async () => {
    answer = () => json(422, { error: { code: 'validation_failed', message: 'Invalid', issues: [{ path: ['input', 'email'], message: 'Email is taken' }] } });
    await mount(renderForm([{ el: 'Input', props: { name: 'email', type: 'email' } }]));
    (container.querySelector('input[name=email]') as HTMLInputElement).value = 'a@b.co';
    await click(container.querySelector('button[type=submit]'));
    const input = container.querySelector('input[name=email]')!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const msg = container.querySelector('[data-ocms-error-for="email"]')!;
    expect(msg.textContent).toBe('Email is taken');
    expect(input.getAttribute('aria-describedby')).toContain(msg.id);
  });

  it('resets on success by default', async () => {
    await mount(renderForm([{ el: 'Input', props: { name: 'note' } }]));
    const note = container.querySelector('input[name=note]') as HTMLInputElement;
    note.value = 'hello';
    await click(container.querySelector('button[type=submit]'));
    expect(posts).toHaveLength(1);
    expect(note.value).toBe('');
  });

  it('a Form with a non-run action (or none) never posts', async () => {
    await mount(<Form action={{ type: 'overlay', op: 'open', target: 'x' } as never}><button type="submit">Go</button></Form>);
    await click(container.querySelector('button'));
    expect(posts).toHaveLength(0);
  });
});

// ── Editor and preview ────────────────────────────────────────────────────────────────────────────────────────────

describe('editor mode', () => {
  it('a run button shows "Runs <label>" and does nothing on click', async () => {
    await mount(<Button label="Add" href={null} action={RUN} />, { mode: 'editor', labels: { 'add-to-cart': 'Add to cart' } });
    const btn = container.querySelector('button')!;
    expect(btn.getAttribute('title')).toBe('Runs Add to cart');
    expect(btn.hasAttribute('data-ocms-editor')).toBe(true);
    await click(btn);
    expect(posts).toHaveLength(0);
  });

  it('without a label the tooltip shows the action name; no provider needed', async () => {
    await mount(<Button label="Add" href={null} action={RUN} />, { mode: 'editor', provider: false });
    expect(container.querySelector('button')!.getAttribute('title')).toBe('Runs add-to-cart');
  });

  it('composed blocks on the editor canvas (_editor) are inert: button and Form', async () => {
    const def = defineComposedBlock({
      ...spec([]),
      tree: { el: 'Stack', children: [{ el: 'Button', props: { label: 'Add', action: RUN } }, spec([{ el: 'Input', props: { name: 'n' } }, submit]).tree] },
    });
    await mount(def.render({ _locale: 'en-US', _editor: true } as never) as ReactNode, { mode: null });
    const run = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Add')!;
    expect(run.getAttribute('title')).toBe('Runs add-to-cart');
    await click(run);
    await click(container.querySelector('button[type=submit]'));
    expect(posts).toHaveLength(0);
  });

  it('a trigger inside [data-ocms-editor] does not run', async () => {
    await mount(<div data-ocms-editor=""><Button label="Add" href={null} action={RUN} /></div>);
    await click(container.querySelector('button'));
    expect(posts).toHaveLength(0);
  });
});

describe('draft preview', () => {
  const toasts = () => Array.from(document.querySelectorAll('.ocms-toast')).map((t) => t.textContent);

  it('a non-previewSafe action does not fetch and shows a toast', async () => {
    await mount(<Button label="Add" href={null} action={RUN} />, { mode: 'preview' });
    await click(container.querySelector('button'));
    expect(posts).toHaveLength(0);
    expect(fetchMock.mock.calls.some(([u, i]) => (i as RequestInit | undefined)?.method === 'POST' || String(u).includes('/api/actions/add-to-cart'))).toBe(false);
    expect(toasts()).toContain('Actions are disabled in preview');
  });

  it('a non-previewSafe Form does not fetch either', async () => {
    await mount(renderForm([{ el: 'Input', props: { name: 'note' } }]), { mode: 'preview' });
    await click(container.querySelector('button[type=submit]'));
    expect(posts).toHaveLength(0);
    expect(toasts()).toContain('Actions are disabled in preview');
  });

  it('useAction in custom code is blocked too (the scope puts the runner in preview)', async () => {
    let run: (() => Promise<unknown>) | null = null;
    function Custom() {
      const a = useAction('add-to-cart');
      run = () => a.run({ params: { productId: 'p1' } });
      return null;
    }
    await mount(<Custom />, { mode: 'preview' });
    await act(async () => {
      await run!();
    });
    expect(posts).toHaveLength(0);
    expect(toasts()).toContain('Actions are disabled in preview');
  });

  it('a run from a custom component\'s mount effect is blocked too', async () => {
    function AutoRun() {
      const a = useAction('add-to-cart');
      React.useEffect(() => {
        void a.run({ params: { productId: 'p1' } });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    }
    await mount(<AutoRun />, { mode: 'preview' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(posts).toHaveLength(0);
  });

  it('leaving preview (scope unmounted or live) lets useAction run again', async () => {
    let run: (() => Promise<unknown>) | null = null;
    function Custom() {
      const a = useAction('add-to-cart');
      run = () => a.run({ params: { productId: 'p1' } });
      return null;
    }
    const client = makeClient();
    const tree = (mode: 'preview' | 'live') => (
      <OpenCloudCmsProvider client={client} initialCustomer={null}>
        <ActionScope mode={mode} page={PAGE}>
          <Custom />
        </ActionScope>
      </OpenCloudCmsProvider>
    );
    await act(async () => root.render(tree('preview')));
    await act(async () => root.render(tree('live')));
    await act(async () => {
      await run!();
    });
    expect(posts).toHaveLength(1);
  });

  it('a previewSafe action runs for real', async () => {
    await mount(<Button label="Ping" href={null} action={{ type: 'run', name: 'safe-ping' }} />, { mode: 'preview' });
    await click(container.querySelector('button'));
    expect(posts).toHaveLength(1);
    expect(toasts()).not.toContain('Actions are disabled in preview');
  });
});

describe('overlay store is the runner UI', () => {
  it('ui.openOverlay from a client hook opens the page overlay', async () => {
    const { defineActionClient } = await import('@opencloudcms/client');
    const client = makeClient();
    const actions = [defineActionClient('add-to-cart', { onSuccess: (_r, ui) => ui.openOverlay('cart') })];
    await act(async () =>
      root.render(
        <OpenCloudCmsProvider client={client} initialCustomer={null} actions={actions}>
          <ActionScope mode="live" page={PAGE}>
            <Button label="Add" href={null} action={RUN} />
            <dialog data-ocms-overlay="cart" />
          </ActionScope>
        </OpenCloudCmsProvider>,
      ),
    );
    await click(container.querySelector('button'));
    expect(posts).toHaveLength(1);
    expect(document.querySelector('dialog')!.hasAttribute('open')).toBe(true);
  });
});

describe('current-entry params (entryRef bound to the current entry)', () => {
  const E1 = '22222222-2222-4222-8222-222222222222';
  const E2 = '33333333-3333-4333-8333-333333333333';
  const BOUND: ButtonAction = { type: 'run', name: 'add-to-cart', params: { productId: '@entry', qty: 1 } };
  const block = (mode: 'single' | 'collection') =>
    defineComposedBlock({
      id: 'blk_buy001', name: 'Buy', label: { 'en-US': 'Buy' }, category: 'shop', version: 1, fields: {},
      binding: { apiId: 'product', mode },
      tree: { el: 'Card', children: [{ el: 'Button', props: { action: BOUND }, bind: { label: { from: 'entry', path: 'title' } } }] },
    });

  it("a composed block's button sends its bound entry's documentId", async () => {
    await mount(block('single').render({ _locale: 'en-US', entry: { documentId: E1, title: 'Shirt' } } as never) as ReactNode);
    await click(container.querySelector('button'));
    expect(posts[0].body.params).toEqual({ productId: E1, qty: 1 });
  });

  it('each item of a collection sends its own entry', async () => {
    const entries = [{ documentId: E1, title: 'A' }, { documentId: E2, title: 'B' }];
    await mount(block('collection').render({ _locale: 'en-US', entries } as never) as ReactNode);
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'B')!;
    await click(btn);
    expect(posts[0].body.params).toEqual({ productId: E2, qty: 1 });
  });

  it('a code block button on a detail template sends the page entry (ActionScope entry); none → the param is dropped', async () => {
    const client = makeClient();
    await act(async () =>
      root.render(
        <OpenCloudCmsProvider client={client} initialCustomer={null}>
          <ActionScope mode="live" page={PAGE} entry={E2}>
            <Button label="Add" href={null} action={BOUND} />
          </ActionScope>
          <ActionScope mode="live" page={PAGE}>
            <Button label="Other" href={null} action={BOUND} />
          </ActionScope>
        </OpenCloudCmsProvider>,
      ),
    );
    const [withEntry, without] = Array.from(container.querySelectorAll('button'));
    await click(withEntry);
    expect(posts[0].body.params).toEqual({ productId: E2, qty: 1 });
    await click(without);
    expect(posts[1].body.params).toEqual({ qty: 1 });
  });

  it('the editor tooltip text comes from the scope (admin locale)', async () => {
    await act(async () =>
      root.render(
        <ActionScope mode="editor" labels={{ 'add-to-cart': 'Thêm vào giỏ' }} runsText="Chạy {label}">
          <Button label="Add" href={null} action={RUN} />
        </ActionScope>,
      ),
    );
    expect(container.querySelector('button')!.getAttribute('title')).toBe('Chạy Thêm vào giỏ');
  });
});

describe('fix round 1: runsTitle', () => {
  it('a label with $ patterns is inserted literally', async () => {
    await act(async () =>
      root.render(
        <ActionScope mode="editor" labels={{ 'add-to-cart': "Pay $& $' now" }}>
          <Button label="Add" href={null} action={RUN} />
        </ActionScope>,
      ),
    );
    expect(container.querySelector('button')!.getAttribute('title')).toBe("Runs Pay $& $' now");
  });
});
