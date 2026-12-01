// @vitest-environment happy-dom
// Button action editor of the block builder and the page editor (`b.action()`).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComposedBlock, defineBlocks, type BlockDefinition } from '@opencloudcms/core/blocks';
import { ActionEditor, overlayNamesInData, treeAnchorIds } from '../../admin/src/block-builder/ActionField';
import { PAGE_CUSTOM_FIELDS } from '../../admin/src/page-editor/custom-fields';
import { BuilderContext, type BuilderModel } from '../../admin/src/block-builder/context';
import { PatternField, RegionLabelField } from '../../admin/src/block-builder/ElementPanel';
import { ELEMENT_PROPS, buildBuilderConfig, paletteCategories, slotRules } from '../../admin/src/block-builder/element-config';
import { CONTAINER_ELEMENTS, dropStraySubmit, puckToTree, treeToPuck } from '../../admin/src/block-builder/tree-puck';
import { actionChoices, actionIssueNames, actionLabels, getActionManifest, paramFields, resetActionManifest } from '../../admin/src/lib/actions';
import type { ActionManifest } from '@opencloudcms/schema';
import { ui } from '@opencloudcms/core/blocks';
import { CanvasFrame } from '../../admin/src/block-builder/style/theme-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const q = <T extends Element = HTMLElement>(sel: string) => container.querySelector(sel) as T | null;

function pick(label: string) {
  act(() => q<HTMLButtonElement>('[role="combobox"]')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.trim() === label);
  expect(option, `option ${label}`).toBeTruthy();
  act(() => option!.click());
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const draw = (props: Partial<Parameters<typeof ActionEditor>[0]> & { onChange: (v: unknown) => void }) =>
  act(() => root.render(createElement(ActionEditor, { id: 'act', label: 'Action', value: undefined, overlays: null, anchors: [], ...props })));

describe('ActionEditor', () => {
  it('offers Link / Open / Close / Toggle / Scroll; Link is the default (no target box)', () => {
    draw({ onChange: vi.fn() });
    expect(q('[role="combobox"]')!.textContent).toContain('Link');
    expect(q('input[data-action-target]')).toBeNull();
    act(() => q<HTMLButtonElement>('[role="combobox"]')!.click());
    const labels = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
    expect(labels).toEqual(['Link', 'Open overlay', 'Close overlay', 'Toggle overlay', 'Scroll to', 'Run an action']);
  });

  it('writes {type:overlay, op:open, target:lien-he}', () => {
    const onChange = vi.fn();
    draw({ onChange });
    pick('Open overlay');
    expect(onChange).not.toHaveBeenCalled(); // open needs a target first
    expect(q('[data-action-pending]')!.textContent).toMatch(/not saved/i);
    type(q<HTMLInputElement>('input[data-action-target]')!, 'lien-he');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'overlay', op: 'open', target: 'lien-he' });
    expect(q('[data-action-pending]')).toBeNull();
  });

  it('rejects target "Bad Name" with an inline error and writes nothing', () => {
    const onChange = vi.fn();
    draw({ onChange, value: { type: 'overlay', op: 'toggle', target: 'menu' } });
    const input = q<HTMLInputElement>('input[data-action-target]')!;
    expect(input.value).toBe('menu');
    type(input, 'Bad Name');
    expect(onChange).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(q('[data-action-error]')!.textContent).toMatch(/lowercase/i);
    expect(q('[data-action-pending]')).not.toBeNull();
  });

  it('close without a target is valid (the containing overlay); Link writes null', () => {
    const onChange = vi.fn();
    draw({ onChange, value: { type: 'overlay', op: 'open', target: 'menu' } });
    pick('Close overlay');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'overlay', op: 'close', target: 'menu' });
    type(q<HTMLInputElement>('input[data-action-target]')!, '');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'overlay', op: 'close' });
    pick('Link');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('scroll targets use the anchor id pattern and list the anchors of the block', () => {
    const onChange = vi.fn();
    draw({ onChange, anchors: ['Features', 'pricing'] });
    pick('Scroll to');
    const input = q<HTMLInputElement>('input[data-action-target]')!;
    const list = container.querySelector(`#${input.getAttribute('list')!}`)!;
    expect([...list.querySelectorAll('option')].map((o) => o.getAttribute('value'))).toEqual(['Features', 'pricing']);
    type(input, 'Features');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'scroll', target: 'Features' });
    type(input, '1abc');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(q('[data-action-error]')).not.toBeNull();
  });

  it('free text is allowed with a warning when the overlay is not on the page', () => {
    const onChange = vi.fn();
    draw({ onChange, overlays: ['lien-he'] });
    pick('Open overlay');
    const input = q<HTMLInputElement>('input[data-action-target]')!;
    type(input, 'lien-he');
    expect(q('[data-action-warning]')).toBeNull();
    type(input, 'other');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'overlay', op: 'open', target: 'other' });
    expect(q('[data-action-warning]')!.textContent).toContain('other');
  });

  it('is disabled read-only', () => {
    draw({ onChange: vi.fn(), readOnly: true, value: { type: 'scroll', target: 'top' } });
    expect(q<HTMLButtonElement>('[role="combobox"]')!.disabled).toBe(true);
    expect(q<HTMLInputElement>('input[data-action-target]')!.disabled).toBe(true);
  });
});

describe('action targets', () => {
  it('anchor ids of the block tree, valid and first seen, in tree order', () => {
    expect(
      treeAnchorIds({
        el: 'Stack',
        props: { anchorId: 'top' },
        children: [{ el: 'Heading', props: { anchorId: 'Features' } }, { el: 'Box', props: { anchorId: '1bad' } }, { el: 'Text', props: { anchorId: 'top' } }],
      }),
    ).toEqual(['top', 'Features']);
  });

  it('overlay names of the overlay blocks on the page data (default name, else a valid name prop), nested slots included', () => {
    const overlay = defineComposedBlock({
      id: 'blk_contact1', name: 'ContactForm', label: { 'en-US': 'Contact' }, category: 'basic', version: 1, fields: {},
      tree: { el: 'Overlay', children: [{ el: 'Heading', bind: { text: { from: 'const', value: 'Hi' } } }] },
    });
    const holder = defineComposedBlock({
      id: 'blk_holder1', name: 'Holder', label: { 'en-US': 'Holder' }, category: 'basic', version: 1, fields: {}, tree: { el: 'Box', children: [{ el: 'Slot' }] },
    });
    const registry = defineBlocks([overlay, holder] as BlockDefinition[]);
    const data = {
      root: { props: {} },
      content: [
        { type: 'ContactForm', props: { id: 'a' } },
        { type: 'Holder', props: { id: 'b', slot: [{ type: 'ContactForm', props: { id: 'c', name: 'lien-he' } }, { type: 'ContactForm', props: { id: 'd', name: 'Bad Name' } }] } },
        // A slot inside a list-field row (rows are plain objects without `type`).
        { type: 'Tabs', props: { id: 'e', items: [{ title: 'A', content: [{ type: 'ContactForm', props: { id: 'f', name: 'in-row' } }] }] } },
      ],
    };
    expect(overlayNamesInData(data, registry)).toEqual(['contact-form', 'lien-he', 'in-row']);
    expect(overlayNamesInData(null, registry)).toEqual([]);
  });

  it('is registered as the page-editor custom field of b.action()', () => {
    expect((PAGE_CUSTOM_FIELDS as Record<string, unknown>).action).toBeTypeOf('function');
  });
});

describe('PatternField (anchorId, Region name)', () => {
  const model = (regions: string[]) =>
    ({ readOnly: false, regionCount: (n: string) => regions.filter((r) => r === n).length }) as unknown as BuilderModel;
  const drawPattern = (pattern: 'name' | 'anchor', value: unknown, onChange: (v: unknown) => void, regions: string[] = []) =>
    act(() =>
      root.render(
        createElement(
          BuilderContext.Provider,
          { value: model(regions) },
          createElement(PatternField as never, { field: { type: 'custom', label: 'Id', metadata: { pattern, required: pattern === 'name' } }, name: 'anchorId', id: 'pf', value, onChange }),
        ),
      ),
    );

  it('anchorId: an invalid id shows the error inline and is not written; empty clears it', () => {
    const onChange = vi.fn();
    drawPattern('anchor', 'top', onChange);
    const input = q<HTMLInputElement>('input[data-pattern]')!;
    type(input, '1bad');
    expect(onChange).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('Start with a letter');
    type(input, 'Features');
    expect(onChange).toHaveBeenLastCalledWith('Features');
    type(input, '');
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('Region name: required, lowercase pattern, and unique in the block', () => {
    const onChange = vi.fn();
    drawPattern('name', 'header', onChange, ['header', 'footer']);
    const input = q<HTMLInputElement>('input[data-pattern]')!;
    type(input, '');
    expect(onChange).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Required');
    type(input, 'footer');
    expect(container.textContent).toContain('Another region is already named footer');
    expect(onChange).not.toHaveBeenCalled();
    type(input, 'main');
    expect(onChange).toHaveBeenLastCalledWith('main');
  });
});

describe('RegionLabelField', () => {
  const drawLabel = (value: unknown, onChange: (v: unknown) => void) =>
    act(() =>
      root.render(
        createElement(
          BuilderContext.Provider,
          { value: { readOnly: false } as unknown as BuilderModel },
          createElement(RegionLabelField as never, { field: { type: 'custom', label: 'Label' }, name: 'label', id: 'rl', value, onChange }),
        ),
      ),
    );

  it('a plain label is edited as text (empty clears it)', () => {
    const onChange = vi.fn();
    drawLabel('Header', onChange);
    const input = q<HTMLInputElement>('input')!;
    expect(input.value).toBe('Header');
    type(input, 'Top bar');
    expect(onChange).toHaveBeenLastCalledWith('Top bar');
    type(input, '');
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('a localized label (set in code) is shown read-only in the current locale, never overwritten', () => {
    const onChange = vi.fn();
    drawLabel({ 'en-US': 'Header', 'vi-VN': 'Đầu trang' }, onChange);
    const input = q<HTMLInputElement>('input')!;
    expect(input.value).toBe('Header');
    expect(input.readOnly).toBe(true);
    expect(container.textContent).not.toContain('[object Object]');
    expect(container.textContent).toMatch(/code/i);
  });
});

// ---- page actions (run): manifest, param fields, the run editor, the Form element ----

const UUID = '0b6f4c1e-8a7d-4f43-9a52-1f0c2d3e4f50';
const MANIFEST: ActionManifest = {
  actions: [
    {
      name: 'place-order',
      label: { 'en-US': 'Place order', 'vi-VN': 'Đặt hàng' },
      hasInput: false,
      requireCustomer: true,
      previewSafe: false,
      params: [
        { name: 'productId', required: true, kind: 'entryRef', apiId: 'product', label: { 'en-US': 'Product', 'vi-VN': 'Sản phẩm' } },
        { name: 'qty', required: false, kind: 'number', min: 1, max: 9, default: 1 },
        { name: 'gift', required: false, kind: 'boolean', default: false },
        { name: 'size', required: false, kind: 'select', options: ['s', 'm'] },
        { name: 'note', required: false, kind: 'text', max: 20 },
        { name: 'then', required: false, kind: 'overlay' },
        { name: 'next', required: false, kind: 'url' },
      ],
    },
    { name: 'contact-submit', label: { 'en-US': 'Send contact message' }, hasInput: true, requireCustomer: false, previewSafe: false, params: [] },
  ],
};

describe('action manifest (admin api client)', () => {
  afterEach(() => {
    resetActionManifest();
    vi.unstubAllGlobals();
  });

  it('GET /api/actions/manifest once (cached); a failure is retried on the next call', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(MANIFEST), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await getActionManifest()).toEqual(MANIFEST);
    expect(await getActionManifest()).toEqual(MANIFEST);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('/api/actions/manifest');
    resetActionManifest();
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 500 }));
    await expect(getActionManifest()).rejects.toThrow();
    expect(await getActionManifest()).toEqual(MANIFEST);
  });

  it('choices: the project actions (labels in the locale) then the built-ins; labels by name', () => {
    expect(actionChoices(MANIFEST, 'vi-VN').map((c) => [c.name, c.builtin])).toEqual([
      ['place-order', false], ['contact-submit', false], ['sign-in', true], ['sign-out', true], ['navigate-back', true],
    ]);
    const labels = actionLabels(MANIFEST, 'vi-VN');
    expect(labels['place-order']).toBe('Đặt hàng');
    expect(labels['contact-submit']).toBe('Send contact message');
    expect(labels['sign-in']).toBe('Sign in');
    expect(labels['navigate-back']).toBe('Go back');
  });

  it('maps each param kind to a field (label, required, limits, options, entry picker, current entry)', () => {
    const def = MANIFEST.actions[0];
    expect(paramFields(def, { locale: 'en-US', entryApiId: 'product' })).toEqual([
      { name: 'productId', label: 'Product', required: true, input: 'entry', apiId: 'product', currentEntry: true },
      { name: 'qty', label: 'qty', required: false, input: 'number', min: 1, max: 9, default: 1 },
      { name: 'gift', label: 'gift', required: false, input: 'boolean', default: false },
      { name: 'size', label: 'size', required: false, input: 'select', options: ['s', 'm'] },
      { name: 'note', label: 'note', required: false, input: 'text', maxLength: 20 },
      { name: 'then', label: 'then', required: false, input: 'overlay' },
      { name: 'next', label: 'next', required: false, input: 'url' },
    ]);
    // "Current entry" only where the trigger sits in an entry of that type (block binding, list item, detail template).
    expect(paramFields(def, { locale: 'vi-VN', entryApiId: 'event' })[0]).toMatchObject({ label: 'Sản phẩm', currentEntry: false });
    expect(paramFields(def, { locale: 'en-US' })[0]).toMatchObject({ currentEntry: false });
  });
});

describe('ActionEditor: run an action', () => {
  // The entry picker of entryRef params reads content types and entries: answer 404 (no network).
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'not_found', message: 'x' } }), { status: 404 })));
  });
  afterEach(() => vi.unstubAllGlobals());
  const ok = { status: 'ok' as const, manifest: MANIFEST };
  const trigger = (sel: string) => q<HTMLButtonElement>(sel)!;
  function choose(sel: string, label: string) {
    act(() => trigger(sel).click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.trim() === label);
    expect(option, `option ${label}`).toBeTruthy();
    act(() => option!.click());
  }
  const param = (name: string) => q<HTMLInputElement>(`[data-param="${name}"] input`)!;
  const paramError = (name: string) => q(`[data-param="${name}"] [data-param-error]`)?.textContent ?? null;

  it('pick "Run an action", then the action: writes {type:run,name}; required params are flagged', () => {
    const onChange = vi.fn();
    draw({ onChange, manifest: ok });
    pick('Run an action');
    expect(onChange).not.toHaveBeenCalled();
    choose('[data-action-name]', 'Place order');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'place-order' });
    expect(paramError('productId')).toMatch(/^Required: the action cannot run without it/);
    expect(q('[data-param="then"]')).not.toBeNull();
  });

  it('typed params: a number in range is written; out of range is shown and not written', () => {
    const onChange = vi.fn();
    draw({ onChange, manifest: ok, value: { type: 'run', name: 'place-order', params: { productId: UUID } } });
    type(param('qty'), '3');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'place-order', params: { productId: UUID, qty: 3 } });
    type(param('qty'), '12');
    expect(paramError('qty')).toMatch(/invalid/i);
    expect(onChange).toHaveBeenCalledTimes(1);
    type(param('next'), '//evil.com');
    expect(paramError('next')).toMatch(/invalid/i);
    type(param('next'), '/thanks');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'place-order', params: { productId: UUID, qty: 3, next: '/thanks' } });
  });

  it('select and boolean params', () => {
    const onChange = vi.fn();
    draw({ onChange, manifest: ok, value: { type: 'run', name: 'place-order', params: { productId: UUID } } });
    choose('[data-param="size"] [role="combobox"]', 'm');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'place-order', params: { productId: UUID, size: 'm' } });
    choose('[data-param="gift"] [role="combobox"]', 'Yes');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'place-order', params: { productId: UUID, size: 'm', gift: true } });
  });

  it('entryRef: "Current entry" where the trigger sits in an entry of that type', () => {
    const onChange = vi.fn();
    draw({ onChange, manifest: ok, entryApiId: 'product', value: { type: 'run', name: 'place-order' } });
    choose('[data-param="productId"] [data-entry-mode]', 'Current entry');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'place-order', params: { productId: '@entry' } });
    expect(paramError('productId')).toBeNull();
  });

  it('entryRef without that context: no "Current entry" choice (the entry picker only)', () => {
    draw({ onChange: vi.fn(), manifest: ok, entryApiId: 'event', value: { type: 'run', name: 'place-order' } });
    expect(q('[data-param="productId"] [data-entry-mode]')).toBeNull();
  });

  it('a built-in action takes no params', () => {
    const onChange = vi.fn();
    draw({ onChange, manifest: ok });
    pick('Run an action');
    choose('[data-action-name]', 'Sign out');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'run', name: 'sign-out' });
    expect(q('[data-param]')).toBeNull();
  });

  it('a stored run action is never turned into a link: unknown name warns; loading or failed manifest keeps it', () => {
    const onChange = vi.fn();
    const stored = { type: 'run' as const, name: 'old-action', params: { a: 1 } };
    draw({ onChange, manifest: ok, value: stored });
    expect(q('[role="combobox"]')!.textContent).toContain('Run an action');
    expect(q('[data-action-name]')!.textContent).toContain('old-action');
    expect(q('[data-action-warning]')!.textContent).toContain('old-action');
    draw({ onChange, manifest: { status: 'loading' }, value: stored });
    expect(q('[data-action-name]')!.textContent).toContain('old-action');
    draw({ onChange, manifest: { status: 'error' }, value: stored });
    expect(q('[data-action-warning]')!.textContent).toMatch(/could not be loaded/i);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('runOnly (a Form): only "Run an action" is offered', () => {
    draw({ onChange: vi.fn(), manifest: ok, runOnly: true });
    act(() => q<HTMLButtonElement>('[role="combobox"]')!.click());
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim())).toEqual(['Run an action']);
  });
});

describe('Form element in the block builder', () => {
  const stub = (() => null) as never;
  const config = buildBuilderConfig({
    collection: false, token: stub, sources: stub, showIf: stub, allow: stub, tracks: stub, style: stub, responsiveSelect: stub, length: stub,
    action: stub, pattern: stub, regionLabel: stub, options: stub, icon: stub, childItems: stub, render: () => stub, root: stub,
  });
  type Comp = {
    fields: Record<string, { metadata?: Record<string, unknown> }>;
    defaultProps: Record<string, unknown>;
    resolveFields: (d: { props: Record<string, unknown> }, p: { fields: Record<string, unknown>; appState?: { data: unknown } }) => Record<string, unknown>;
    resolveData: (d: { props: Record<string, unknown> }, p: { lastData: null; trigger: string }) => { props: Record<string, unknown> };
  };
  const comp = (el: string) => config.components[el] as unknown as Comp;

  it('is offered in the Form palette, holds elements, never another Form', () => {
    expect(paletteCategories({ collection: false, overlayRoot: false, emptyRoot: false }).form.components[0]).toBe('Form');
    expect(CONTAINER_ELEMENTS).toContain('Form');
    expect(slotRules('Form', false).disallow).toContain('Form');
    expect(comp('Form').fields).toHaveProperty('children');
  });

  it('props: a run-only action and resetOnSuccess (default on)', () => {
    expect(ELEMENT_PROPS.Form.map((p) => p.name)).toEqual(['action', 'resetOnSuccess']);
    expect(comp('Form').fields.action.metadata).toMatchObject({ runOnly: true });
    expect(comp('Form').defaultProps.resetOnSuccess).toBe(true);
  });

  it('Button "submit" is offered only inside a Form; a submit Button drops its action', () => {
    const tree = {
      el: 'Stack' as const,
      children: [
        { el: 'Button' as const, props: { label: 'Out' } },
        { el: 'Form' as const, props: { action: { type: 'run', name: 'contact-submit' } }, children: [{ el: 'Box' as const, children: [{ el: 'Button' as const, props: { label: 'In' } }] }] },
      ],
    };
    const { data } = treeToPuck({ tree });
    const find = (label: string): Record<string, unknown> => {
      let hit: Record<string, unknown> | undefined;
      const walk = (v: unknown) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== 'object') return;
        const o = v as Record<string, unknown>;
        if (o.props && (o.props as Record<string, unknown>).label === label) hit = o.props as Record<string, unknown>;
        Object.values(o).forEach(walk);
      };
      walk(data);
      return hit!;
    };
    const b = comp('Button');
    expect(b.resolveFields({ props: find('Out') }, { fields: b.fields, appState: { data } })).not.toHaveProperty('submit');
    expect(b.resolveFields({ props: find('In') }, { fields: b.fields, appState: { data } })).toHaveProperty('submit');
    const r = b.resolveData({ props: { id: 'x', submit: true, action: { type: 'run', name: 'sign-in' } } }, { lastData: null, trigger: 'replace' });
    expect(r.props.action).toBeUndefined();
  });
});

describe('editor canvas: action triggers never run there', () => {
  afterEach(() => {
    resetActionManifest();
    vi.unstubAllGlobals();
  });

  it('CanvasFrame (page editor, base frame, block builder) is an editor action scope with manifest labels', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(MANIFEST), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const button = createElement(ui.Button, { label: 'Buy', href: null, action: { type: 'run', name: 'place-order', params: { productId: UUID } } });
    await act(async () => root.render(createElement(CanvasFrame, null, button)));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    const el = q<HTMLButtonElement>('button')!;
    expect(el.getAttribute('title')).toBe('Runs Place order');
    expect(el.hasAttribute('data-ocms-editor')).toBe(true);
    act(() => el.click());
    expect(fetchMock.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual(['/api/actions/manifest']);
  });
});

describe('fix round 1', () => {
  it('a submit Button moved out of its Form loses `submit` (its action field works again); inside a Form it keeps it', () => {
    const tree = {
      el: 'Stack' as const,
      children: [
        { el: 'Button' as const, props: { label: 'Out', submit: true } },
        { el: 'Form' as const, props: { action: { type: 'run', name: 'contact-submit' } }, children: [{ el: 'Box' as const, children: [{ el: 'Button' as const, props: { label: 'In', submit: true } }] }] },
      ],
    };
    const { data } = treeToPuck({ tree });
    const fixed = dropStraySubmit(data)!;
    expect(fixed).not.toBeNull();
    const out = puckToTree(fixed);
    expect(out.children![0].props).toEqual({ label: 'Out' });
    expect(out.children![1].children![0].children![0].props).toEqual({ label: 'In', submit: true });
    expect(dropStraySubmit(fixed)).toBeNull();
  });

  it('the submit toggle stays visible on a stray submit Button (so it can be turned off)', () => {
    const stub = (() => null) as never;
    const config = buildBuilderConfig({
      collection: false, token: stub, sources: stub, showIf: stub, allow: stub, tracks: stub, style: stub, responsiveSelect: stub, length: stub,
      action: stub, pattern: stub, regionLabel: stub, options: stub, icon: stub, childItems: stub, render: () => stub, root: stub,
    });
    const b = config.components.Button as unknown as { fields: Record<string, unknown>; resolveFields: (d: unknown, p: unknown) => Record<string, unknown> };
    expect(b.resolveFields({ props: { id: 'x', submit: true } }, { fields: b.fields, appState: { data: { content: [] } } })).toHaveProperty('submit');
  });

  it('publish error names: action.param from invalid_action_params issues', () => {
    expect(actionIssueNames([{ path: ['add-to-cart', 'qty'] }, { path: ['add-to-cart', 'qty'] }, { path: ['buy', 'product'] }, { path: [] }, null])).toBe('add-to-cart.qty, buy.product');
  });

  it("the editor flags a stored '@entry' where there is no current entry of that type", () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    draw({ onChange: vi.fn(), manifest: { status: 'ok', manifest: MANIFEST }, entryApiId: null, value: { type: 'run', name: 'place-order', params: { productId: '@entry' } } });
    expect(q('[data-param="productId"] [data-param-error]')!.textContent).toMatch(/invalid/i);
    vi.unstubAllGlobals();
  });
});
