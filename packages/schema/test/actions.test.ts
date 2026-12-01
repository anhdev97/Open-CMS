import { describe, expect, it } from 'vitest';
import { ANCHOR_ID_RE, OVERLAY_NAME_RE, validateButtonAction, type ActionManifest } from '../src/actions';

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
  it('with a manifest', () => {
    expect(m({ type: 'run', name: 'place-order', params: { productId: 'abc', qty: 1, size: 'm' } })).toEqual([]);
    expect(m({ type: 'run', name: 'nope' })).toEqual(['a.name|unknown_action']);
    expect(m({ type: 'run', name: 'place-order' }).map((x) => x.split('|')[0])).toEqual(['a.params.productId']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: 'abc', qty: 'x' } }).map((x) => x.split('|')[0])).toEqual(['a.params.qty']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: 'abc', gift: 'yes' } }).map((x) => x.split('|')[0])).toEqual(['a.params.gift']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: 'abc', size: 'xl' } }).map((x) => x.split('|')[0])).toEqual(['a.params.size']);
    expect(m({ type: 'run', name: 'place-order', params: { productId: 'abc', price: 1 } }).map((x) => x.split('|')[0])).toEqual(['a.params.price']);
  });
  it('built-in client actions need no manifest entry and take no params', () => {
    for (const name of ['sign-in', 'sign-out', 'navigate-back']) expect(m({ type: 'run', name })).toEqual([]);
    expect(m({ type: 'run', name: 'sign-in', params: { a: 1 } }).map((x) => x.split('|')[0])).toEqual(['a.params.a']);
  });
});
