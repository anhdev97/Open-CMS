import { describe, expect, it } from 'vitest';
import { newOrderCode, parseOrderBody, priceOrder, type PricedProduct } from '../src/store/order-pricing';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

const products: PricedProduct[] = [
  { documentId: A, name: 'Linen shirt', slug: 'linen-shirt', price: { amount: 390000, currency: 'VND' }, active: true },
  { documentId: B, name: 'Canvas tote', slug: 'canvas-tote', price: { amount: 150000, currency: 'VND' }, active: null },
];

describe('parseOrderBody', () => {
  it('accepts items with uuid productId and integer qty 1..99', () => {
    expect(parseOrderBody({ items: [{ productId: A, qty: 1 }, { productId: B, qty: 99 }] })).toEqual({
      ok: true,
      items: [{ productId: A, qty: 1 }, { productId: B, qty: 99 }],
    });
  });

  it.each([
    ['no items', { items: [] }],
    ['missing items', {}],
    ['qty 0', { items: [{ productId: A, qty: 0 }] }],
    ['qty 100', { items: [{ productId: A, qty: 100 }] }],
    ['qty 1.5', { items: [{ productId: A, qty: 1.5 }] }],
    ['qty as string', { items: [{ productId: A, qty: '2' }] }],
    ['productId not a uuid', { items: [{ productId: 'abc', qty: 1 }] }],
    ['a price from the client', { items: [{ productId: A, qty: 1, price: 1 }] }],
    ['a customerId from the client', { items: [{ productId: A, qty: 1 }], customerId: 'x' }],
    ['not an object', 'nope'],
  ])('refuses %s', (_label, body) => {
    const r = parseOrderBody(body);
    expect(r.ok).toBe(false);
  });
});

describe('priceOrder', () => {
  it('uses the published prices, merges repeated products and sums the total', () => {
    const r = priceOrder(
      [{ productId: A, qty: 1 }, { productId: B, qty: 2 }, { productId: A, qty: 1 }],
      products,
    );
    expect(r).toEqual({
      ok: true,
      items: [
        { productId: A, sku: 'linen-shirt', name: 'Linen shirt', quantity: 2, price: { amount: 390000, currency: 'VND' } },
        { productId: B, sku: 'canvas-tote', name: 'Canvas tote', quantity: 2, price: { amount: 150000, currency: 'VND' } },
      ],
      total: { amount: 1080000, currency: 'VND' },
    });
  });

  it('refuses a product that is not published (absent from the list)', () => {
    expect(priceOrder([{ productId: C, qty: 1 }], products)).toMatchObject({ ok: false, code: 'product_unavailable' });
  });

  it('refuses a product marked not active or without a price', () => {
    const off = [{ ...products[0]!, active: false }];
    expect(priceOrder([{ productId: A, qty: 1 }], off)).toMatchObject({ ok: false, code: 'product_unavailable' });
    const noPrice = [{ ...products[0]!, price: null }];
    expect(priceOrder([{ productId: A, qty: 1 }], noPrice)).toMatchObject({ ok: false, code: 'product_unavailable' });
  });

  it('refuses mixed currencies', () => {
    const usd = [products[0]!, { ...products[1]!, price: { amount: 6, currency: 'USD' } }];
    expect(priceOrder([{ productId: A, qty: 1 }, { productId: B, qty: 1 }], usd)).toMatchObject({ ok: false, code: 'mixed_currency' });
  });

  it('refuses a merged quantity over 99', () => {
    expect(priceOrder([{ productId: A, qty: 60 }, { productId: A, qty: 40 }], products)).toMatchObject({ ok: false, code: 'validation_failed' });
  });

  it('keeps decimal amounts exact to 4 places', () => {
    const usd = [{ ...products[0]!, price: { amount: 0.1, currency: 'USD' } }];
    expect(priceOrder([{ productId: A, qty: 3 }], usd)).toMatchObject({ ok: true, total: { amount: 0.3, currency: 'USD' } });
  });
});

describe('newOrderCode', () => {
  it('is MS-YYMMDD-XXXXXX and differs between calls', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    const a = newOrderCode(at);
    expect(a).toMatch(/^MS-261201-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(newOrderCode(at)).not.toBe(a);
  });
});
