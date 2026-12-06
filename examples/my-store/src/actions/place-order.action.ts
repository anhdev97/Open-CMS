// Server half of the "Mua ngay" / "Buy now" button of the product detail template (ProductTabs, bound to the product
// of the URL): places a one-product order for the signed-in customer. Runs in Nest through POST /api/actions/place-order;
// the browser half (hooks: confirm, go to the order page) is ./place-order.client.ts.
//
// Nothing the browser sends is trusted: params are re-validated by core (an unknown key such as `price` or
// `customerId` is refused with 422), the product must be published, prices come from its published version
// (src/store/order-pricing.ts, the same pricing as POST /api/store/orders) and the owner is the session's customer.
import { ConflictException } from '@nestjs/common';
import { ActionError, defineAction, p, type ActionContext } from '@opencloudcms/core';
import type { Order, Product } from '../generated';
import { newOrderCode, priceOrder } from '../store/order-pricing';

export interface PlaceOrderResult {
  code: string;
}

/** `code` is a required field: always set on a stored order. */
const resultOf = (o: Order): PlaceOrderResult => ({ code: o.code ?? '' });

/** The caller's order made by this request id (a retry of the same click), if any. */
async function orderOf(ctx: ActionContext): Promise<Order | undefined> {
  // ctx.private reads are not scoped to the customer: filter by the owner as well.
  const { data } = await ctx.private.list('order', { filter: { requestId: ctx.requestId, customerId: ctx.customer!.id }, limit: 1 });
  return data[0] as unknown as Order | undefined;
}

/** Whether a `409 unique_violation` names `field` in its issue paths (core's `mapUniqueViolation`). */
function conflictOn(e: ConflictException, field: string): boolean {
  const body = e.getResponse() as { issues?: { path?: unknown }[] } | string;
  if (typeof body !== 'object' || !Array.isArray(body.issues)) return false;
  return body.issues.some((i) => Array.isArray(i?.path) && i.path[0] === field);
}

export default defineAction('place-order', {
  label: { 'en-US': 'Place order', 'vi-VN': 'Đặt hàng' },
  params: {
    // In the builder: bound to the current entry ('@entry') of the product detail template.
    productId: p.entryRef('product', { required: true, label: { 'en-US': 'Product', 'vi-VN': 'Sản phẩm' } }),
    qty: p.number({ min: 1, max: 99, default: 1, label: { 'en-US': 'Quantity', 'vi-VN': 'Số lượng' } }),
  },
  requireCustomer: true,
  rateLimit: { perCustomer: 10, perIp: 30, windowSec: 60 },
  run: async ({ params }, ctx): Promise<PlaceOrderResult> => {
    // Idempotency: the runner sends one request id per click (`req.id` → ctx.requestId). A retry of that request
    // (network error, double submit that got through) answers the order it already made.
    const existing = await orderOf(ctx);
    if (existing) return resultOf(existing);

    const { data } = await ctx.entries.list('product', {
      status: 'published',
      filter: { 'documentId[in]': params.productId },
      locale: ctx.locale,
      limit: 1,
    });
    const priced = priceOrder([{ productId: params.productId, qty: params.qty }], data as unknown as Product[]);
    if (!priced.ok) throw new ActionError(priced.code, priced.message);

    const create = async () => {
      const { data: order } = await ctx.private.create('order', {
        code: newOrderCode(),
        orderStatus: 'pending',
        items: priced.items,
        total: priced.total,
        customerId: ctx.customer!.id,
        requestId: ctx.requestId,
      });
      return resultOf(order as unknown as Order);
    };
    try {
      return await create();
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e;
      // `requestId` is unique: the same request arrived twice at once and the other call made the order.
      if (conflictOn(e, 'requestId')) {
        const again = await orderOf(ctx);
        if (again) return resultOf(again);
        throw new ActionError('duplicate_request', 'This request was already used');
      }
      // Any other unique value (the random order `code`): not a duplicate, try once more with a new code.
      return await create();
    }
  },
});
