import { describe, expect, it } from 'vitest';
import * as m from '../src/index';
import * as server from '../src/server';

const { utils } = m;

describe('utils namespace', () => {
  it('is exported only as one namespace object', () => {
    expect(typeof m.utils.formatMoney).toBe('function');
    for (const name of ['formatMoney', 'formatDate', 'normalizeIdentifier', 'safeReturnTo', 'buildQuery']) {
      expect(name in m).toBe(false);
      expect(name in server).toBe(false);
      expect(typeof (utils as Record<string, unknown>)[name]).toBe('function');
    }
    expect(typeof server.utils.formatMoney).toBe('function');
  });
});

describe('utils.safeReturnTo', () => {
  it.each([['//a'], ['/\\a'], ['/a\tb'], ['x'], ['https://evil.com'], [undefined], ['']])('%j -> /', (v) => {
    expect(utils.safeReturnTo(v as string | undefined)).toBe('/');
  });
  it.each(['/', '/account', '/a?b=1#c'])('keeps %s', (v) => expect(utils.safeReturnTo(v)).toBe(v));
});

describe('utils.normalizeIdentifier', () => {
  it.each(['0912 345 678', '+84912345678', '84912345678'])('phone %s -> E.164', (raw) => {
    expect(utils.normalizeIdentifier(raw, 'VN')).toEqual({ kind: 'phone', value: '+84912345678' });
  });
  it('trims and lower-cases email', () => {
    expect(utils.normalizeIdentifier(' A@B.com ', 'VN')).toEqual({ kind: 'email', value: 'a@b.com' });
  });
  it.each(['abc', '', '123', 'a@', '@b.com', 'a b@c.com'])('invalid %j -> null', (raw) => {
    expect(utils.normalizeIdentifier(raw, 'VN')).toBeNull();
  });
});

describe('utils.formatMoney / formatDate / buildQuery', () => {
  it('formatMoney uses Intl currency', () => {
    expect(utils.formatMoney({ amount: 12.5, currency: 'USD' }, 'en-US')).toBe('$12.50');
    expect(utils.formatMoney({ amount: 100000, currency: 'VND' }, 'vi-VN')).toBe(new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(100000));
  });
  it('formatDate: date and datetime', () => {
    const d = '2026-03-05T14:30:00Z';
    expect(utils.formatDate(d, 'en-US')).toBe(new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(d)));
    expect(utils.formatDate(new Date(d), 'en-US', 'datetime')).toBe(
      new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d)),
    );
  });
  it('buildQuery skips empty values, joins arrays, encodes', () => {
    expect(utils.buildQuery({ a: 1, b: 'x y', c: undefined, d: null, e: ['p', 'q'] })).toBe('a=1&b=x+y&e=p,q');
    expect(utils.buildQuery({})).toBe('');
  });
});
