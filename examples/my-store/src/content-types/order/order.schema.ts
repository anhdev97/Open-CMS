// Source of truth for this content type. Edit by hand or from the admin
// Content Type Builder (which rewrites this file), then run `opencloudcms migrate:create`.
import { defineContentType, f } from '@opencloudcms/schema';

export default defineContentType({
  id: 'ct_order01',
  apiId: 'order',
  displayName: { 'en-US': 'Order', 'vi-VN': 'Đơn hàng' },
  group: 'shop',
  // Private: never served by /api/content, absent from the builders' type pickers, references and /media.
  // Orders are written by the server (scripts/seed-orders.ts, a checkout module) through PrivateEntriesService.
  private: true,
  fields: {
    code: f.text({ id: 'fld_order_code', required: true, unique: true }),
    // pending | paid | shipped | cancelled (no select field kind yet). Not `status`: that name is reserved for the
    // entry's draft/published status.
    orderStatus: f.text({ id: 'fld_order_status', required: true }),
    // readOnly: shown in the admin, written only by the server API.
    items: f.json({ id: 'fld_order_items', readOnly: true }),
    total: f.money({ id: 'fld_order_total', readOnly: true }),
    // Asset fields of a private type store private files (no /media URL, permission-checked download).
    invoice: f.asset({ id: 'fld_order_invoice', accept: ['application/pdf'] }),
    // The storefront customer who placed the order (src/store/orders.controller.ts sets it from the signed-in
    // customer, never from the request). Indexed: GET /api/store/orders filters on it.
    customerId: f.text({ id: 'fld_order_customer', readOnly: true, indexed: true }),
    // The page action request id (`ctx.requestId`) of an order placed by the `place-order` action
    // (src/actions/place-order.action.ts): a retry of the same click finds this order instead of making another.
    // Unique, so two concurrent retries cannot both insert. Empty for orders made elsewhere.
    requestId: f.text({ id: 'fld_order_request', readOnly: true, unique: true }),
  },
});
