import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import placeOrder from '../src/actions/place-order.action';

const PRODUCT = '11111111-1111-4111-8111-111111111111';
const REQ = '99999999-9999-4999-8999-999999999999';
const product = { documentId: PRODUCT, name: 'Linen shirt', slug: 'linen-shirt', price: { amount: 390000, currency: 'VND' }, active: true };

const conflict = (field?: string) =>
  new ConflictException({
    code: 'unique_violation',
    message: field ? `${field} is already used` : 'A unique value is already used',
    ...(field ? { issues: [{ path: [field], message: 'already used' }] } : {}),
  });

function ctxWith(create: (data: Record<string, unknown>) => unknown, existingAfterConflict?: Record<string, unknown>) {
  let lists = 0;
  const created: Record<string, unknown>[] = [];
  const ctx = {
    requestId: REQ,
    locale: 'vi-VN',
    customer: { id: 'cust-1' },
    entries: { list: vi.fn(async () => ({ data: [product] })) },
    private: {
      list: vi.fn(async () => ({ data: lists++ === 0 || !existingAfterConflict ? [] : [existingAfterConflict] })),
      create: vi.fn(async (_apiId: string, data: Record<string, unknown>) => {
        created.push(data);
        return { data: create(data) };
      }),
    },
  };
  return { ctx, created };
}

const run = (ctx: unknown) => placeOrder.run({ params: { productId: PRODUCT, qty: 1 }, input: undefined } as never, ctx as never);

describe('place-order conflicts', () => {
  it('a requestId conflict answers the order the other call made', async () => {
    const { ctx, created } = ctxWith(() => {
      throw conflict('requestId');
    }, { code: 'MS-261203-AAAAAA', requestId: REQ });
    await expect(run(ctx)).resolves.toEqual({ code: 'MS-261203-AAAAAA' });
    expect(created).toHaveLength(1);
  });

  it('an order-code collision is not a duplicate: retried once with a new code', async () => {
    let n = 0;
    const { ctx, created } = ctxWith((data) => {
      if (n++ === 0) throw conflict('code');
      return { ...data };
    }, { code: 'MS-WRONG', requestId: REQ });
    const r = await run(ctx);
    expect(created).toHaveLength(2);
    expect(created[1].code).not.toBe(created[0].code);
    expect(created[1].requestId).toBe(REQ);
    expect(r).toEqual({ code: created[1].code });
  });

  it('a second collision is not retried again', async () => {
    const { ctx, created } = ctxWith(() => {
      throw conflict('code');
    });
    await expect(run(ctx)).rejects.toBeInstanceOf(ConflictException);
    expect(created).toHaveLength(2);
  });

  it('a conflict without a requestId issue path is not a duplicate_request', async () => {
    let n = 0;
    const { ctx, created } = ctxWith((data) => {
      if (n++ === 0) throw conflict();
      return { ...data };
    });
    const r = await run(ctx);
    expect(created).toHaveLength(2);
    expect(r).toEqual({ code: created[1].code });
  });
});
