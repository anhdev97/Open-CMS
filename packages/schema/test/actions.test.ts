import { describe, expect, it } from 'vitest';
import { ANCHOR_ID_RE, CURRENT_ENTRY, OVERLAY_NAME_RE, resolveActionEntry, validateButtonAction, type ActionManifest } from '../src/actions';
import { validateComposedSpec } from '../src/composed-block';

const paths = (v: unknown) => validateButtonAction(v, ['a']).map((i) => i.path.join('.'));

describe('validateButtonAction', () => {
  it('accepts valid actions', () => {
    expect(paths({ type: 'overlay', op: 'open', target: 'menu-mobile' })).toEqual([]);
    expect(paths({ type: 'overlay', op: 'toggle', target: 'menu' })).toEqual([]);
    expect(paths({ type: 'overlay', op: 'close' })).toEqual([]);
    expect(paths({ type: 'overlay', op: 'close', target: 'menu' })).toEqual([]);
    expect(paths({ type: 'scroll', target: 'gioi-thieu' })).toEqual([]);
  });
  it('requires a target for open and toggle', () => {
    expect(paths({ type: 'overlay', op: 'open' })).toEqual(['a.target']);
    expect(paths({ type: 'overlay', op: 'toggle' })).toEqual(['a.target']);
  });
  it('rejects bad values', () => {
    expect(paths({ type: 'overlay', op: 'zoom', target: 'x' })).toEqual(['a.op']);
    expect(paths({ type: 'overlay', op: 'open', target: 'Bad Name' })).toEqual(['a.target']);
    expect(paths({ type: 'scroll', target: '1bad' })).toEqual(['a.target']);
    expect(paths({ type: 'scroll' })).toEqual(['a.target']);
    expect(paths({ type: 'nope' })).toEqual(['a.type']);
    expect(paths('x')).toEqual(['a']);
  });
  it('exports the name patterns', () => {
    expect(OVERLAY_NAME_RE.test('a'.repeat(32))).toBe(true);
    expect(OVERLAY_NAME_RE.test('a'.repeat(33))).toBe(false);
    expect(ANCHOR_ID_RE.test('a_b-1')).toBe(true);
    expect(ANCHOR_ID_RE.test('a b')).toBe(false);
  });
});

describe('run action', () => {
  const manifest: ActionManifest = { actions: [
    { name: 'place-order', label: 'Place order', hasInput: false, requireCustomer: true, previewSafe: false, params: [
      { name: 'productId', required: true, kind: 'entryRef', apiId: 'product' },
      { name: 'qty', required: false, kind: 'number' },
      { name: 'gift', required: false, kind: 'boolean' },
      { name: 'size', required: false, kind: 'select', options: ['s', 'm'] },
      { name: 'note', required: false, kind: 'text', max: 10 },
    ] },
  ] };
  const m = (v: unknown) => validateButtonAction(v, ['a'], manifest).map((i) => `${i.path.join('.')}|${i.message}`);
  it('shape-only without a manifest', () => {
    expect(paths({ type: 'run', name: 'place-order', params: { productId: 'x', qty: 2, gift: true, n: null } })).toEqual([]);
    expect(paths({ type: 'run', name: 'Bad' })).toEqual(['a.name']);
    expect(paths({ type: 'run' })).toEqual(['a.name']);
    expect(paths({ type: 'run', name: 'ok-name', params: { a: { b: 1 } } })).toEqual(['a.params.a']);
    expect(paths({ type: 'run', name: 'ok-name', params: [] })).toEqual(['a.params']);
    expect(paths({ type: 'overlay', op: 'open', target: 'menu' })).toEqual([]);
  });
  const ID = '0b6f4c1e-8a7d-4f43-9a52-1f0c2d3e4f50';
  it('with a manifest', () => {
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, qty: 1, size: 'm' } })).toEqual([]);
    expect(m({ type: 'run', name: 'nope' })).toEqual(['a.name|unknown_action']);
    expect(m({ type: 'run', name: 'place-order' }).map((x) => x.split('|')[0])).toEqual(['a.params.productId']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, qty: 'x' } }).map((x) => x.split('|')[0])).toEqual(['a.params.qty']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, gift: 'yes' } }).map((x) => x.split('|')[0])).toEqual(['a.params.gift']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, size: 'xl' } }).map((x) => x.split('|')[0])).toEqual(['a.params.size']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, price: 1 } }).map((x) => x.split('|')[0])).toEqual(['a.params.price']);
  });
  it('built-in client actions need no manifest entry and take no params', () => {
    for (const name of ['sign-in', 'sign-out', 'navigate-back']) expect(m({ type: 'run', name })).toEqual([]);
    expect(m({ type: 'run', name: 'sign-in', params: { a: 1 } }).map((x) => x.split('|')[0])).toEqual(['a.params.a']);
  });
  it('checks param values like the server: entryRef uuid, number min/max, text max, url rule', () => {
    const man: ActionManifest = { actions: [{ name: 'act', params: [
      { name: 'ref', required: false, kind: 'entryRef', apiId: 'product' },
      { name: 'n', required: false, kind: 'number', min: 1, max: 5 },
      { name: 't', required: false, kind: 'text', max: 3 },
      { name: 'u', required: false, kind: 'url' },
    ] }] };
    const bad = (params: Record<string, unknown>) => validateButtonAction({ type: 'run', name: 'act', params }, ['a'], man).map((i) => i.path.join('.'));
    expect(bad({ ref: ID, n: 1, t: 'abc', u: '/cart' })).toEqual([]);
    expect(bad({ ref: ID.toUpperCase(), n: 5, u: 'https://example.com/x' })).toEqual([]);
    expect(bad({ ref: 'abc' })).toEqual(['a.params.ref']);
    expect(bad({ n: 0 })).toEqual(['a.params.n']);
    expect(bad({ n: 6 })).toEqual(['a.params.n']);
    expect(bad({ t: 'abcd' })).toEqual(['a.params.t']);
    for (const u of ['//evil.com', '/a\\b', 'http://example.com', 'javascript:alert(1)', '/a\nb', 'cart']) expect(bad({ u }), u).toEqual(['a.params.u']);
    // An empty string is absent (as on the server).
    expect(bad({ t: '' })).toEqual([]);
  });
  it('accepts the current-entry binding for an entryRef param only', () => {
    expect(CURRENT_ENTRY).toBe('@entry');
    expect(m({ type: 'run', name: 'place-order', params: { productId: CURRENT_ENTRY } })).toEqual([]);
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, note: CURRENT_ENTRY } })).toEqual([]);
    expect(m({ type: 'run', name: 'place-order', params: { productId: ID, size: CURRENT_ENTRY } }).map((x) => x.split('|')[0])).toEqual(['a.params.size']);
  });
});

describe('resolveActionEntry', () => {
  const ID = '0b6f4c1e-8a7d-4f43-9a52-1f0c2d3e4f50';
  it('replaces the current-entry binding by the entry id; drops it without an entry', () => {
    const a = { type: 'run' as const, name: 'place-order', params: { productId: CURRENT_ENTRY, qty: 2 } };
    expect(resolveActionEntry(a, ID)).toEqual({ type: 'run', name: 'place-order', params: { productId: ID, qty: 2 } });
    expect(resolveActionEntry(a, null)).toEqual({ type: 'run', name: 'place-order', params: { qty: 2 } });
    expect(a.params.productId).toBe(CURRENT_ENTRY);
  });
  it('returns other actions as they are', () => {
    const o = { type: 'overlay' as const, op: 'open' as const, target: 'x' };
    expect(resolveActionEntry(o, ID)).toBe(o);
    const r = { type: 'run' as const, name: 'x-y', params: { a: 1 } };
    expect(resolveActionEntry(r, ID)).toBe(r);
    expect(resolveActionEntry(undefined, ID)).toBeUndefined();
  });
});

describe('composed spec with the action manifest', () => {
  const spec = (action: unknown) => ({
    id: 'blk_abc123', name: 'Buy', label: { 'en-US': 'Buy' }, category: 'basic', version: 1, fields: {},
    tree: { el: 'Box', children: [{ el: 'Button', props: { action }, bind: { label: { from: 'const', value: 'Buy' } } }] },
  });
  const man: ActionManifest = { actions: [{ name: 'place-order', params: [{ name: 'qty', required: true, kind: 'number' }] }] };
  it('checks run actions against the manifest when given (unknown name, params); built-ins pass', () => {
    expect(validateComposedSpec(spec({ type: 'run', name: 'nope' }))).toEqual([]);
    expect(validateComposedSpec(spec({ type: 'run', name: 'nope' }), { actions: man }).map((i) => i.message)).toEqual(['unknown_action']);
    // A missing required param is not a save error (fix round 1); a wrong type is.
    expect(validateComposedSpec(spec({ type: 'run', name: 'place-order' }), { actions: man })).toEqual([]);
    expect(validateComposedSpec(spec({ type: 'run', name: 'place-order', params: { qty: 'x' } }), { actions: man }).map((i) => i.path.join('.'))).toEqual(['tree.children.0.props.action.params.qty']);
    expect(validateComposedSpec(spec({ type: 'run', name: 'place-order', params: { qty: 1 } }), { actions: man })).toEqual([]);
    expect(validateComposedSpec(spec({ type: 'run', name: 'sign-out' }), { actions: man })).toEqual([]);
  });
});

describe('fix round 1: current entry context, block-save required params', () => {
  const ID = '0b6f4c1e-8a7d-4f43-9a52-1f0c2d3e4f50';
  const man: ActionManifest = { actions: [{ name: 'buy', params: [
    { name: 'product', required: true, kind: 'entryRef', apiId: 'product' },
    { name: 'qty', required: true, kind: 'number', max: 5 },
  ] }] };
  const run = (product: unknown) => ({ type: 'run', name: 'buy', params: { product, qty: 1 } });
  const msgs = (v: unknown, opts?: Parameters<typeof validateButtonAction>[3]) => validateButtonAction(v, ['a'], man, opts).map((i) => i.path.join('.'));
  it("'@entry' needs a current entry of the param's type when the context is known", () => {
    expect(msgs(run(CURRENT_ENTRY))).toEqual([]);
    expect(msgs(run(CURRENT_ENTRY), { entry: { apiId: 'product' } })).toEqual([]);
    expect(msgs(run(CURRENT_ENTRY), { entry: { apiId: 'event' } })).toEqual(['a.params.product']);
    expect(msgs(run(CURRENT_ENTRY), { entry: { apiId: null } })).toEqual(['a.params.product']);
    expect(msgs(run(ID), { entry: { apiId: null } })).toEqual([]);
  });
  it('skipRequired leaves out missing required params only', () => {
    expect(msgs({ type: 'run', name: 'buy' }, { skipRequired: true })).toEqual([]);
    expect(msgs({ type: 'run', name: 'buy', params: { qty: 9 } }, { skipRequired: true })).toEqual(['a.params.qty']);
  });
  const spec = (tree: unknown, binding?: unknown) => ({
    id: 'blk_abc123', name: 'Buy', label: { 'en-US': 'Buy' }, category: 'basic', version: 1, fields: {}, ...(binding ? { binding } : {}), tree,
  });
  const btn = (action: unknown) => ({ el: 'Button', props: { action }, bind: { label: { from: 'const', value: 'Buy' } } });
  const issues = (s: unknown) => validateComposedSpec(s, { actions: man }).map((i) => i.path.join('.'));
  it("composed: '@entry' only under a binding or CollectionList item of the param's type; missing required params pass", () => {
    expect(issues(spec({ el: 'Box', children: [btn(run(CURRENT_ENTRY))] }))).toEqual(['tree.children.0.props.action.params.product']);
    expect(issues(spec({ el: 'Box', children: [btn(run(CURRENT_ENTRY))] }, { apiId: 'product', mode: 'single' }))).toEqual([]);
    expect(issues(spec({ el: 'Box', children: [btn(run(CURRENT_ENTRY))] }, { apiId: 'event', mode: 'single' }))).toEqual(['tree.children.0.props.action.params.product']);
    const list = { el: 'Box', children: [{ el: 'CollectionList', props: { key: 'items', apiId: 'product' }, children: [{ el: 'Card', children: [btn(run(CURRENT_ENTRY))] }] }] };
    expect(issues(spec(list)).filter((p) => p.includes('action'))).toEqual([]);
    expect(issues(spec({ el: 'Box', children: [btn({ type: 'run', name: 'buy' })] }))).toEqual([]);
    expect(issues(spec({ el: 'Box', children: [btn({ type: 'run', name: 'nope' })] }))).toEqual(['tree.children.0.props.action.name']);
  });
});

