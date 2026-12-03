// Browser half of `place-order` (./place-order.action.ts is the server half). Browser-only: compiled by Next, excluded
// from tsconfig.server.json. The runner has already sent signed-out shoppers to /account/login?returnTo=<this page>
// (the action sets requireCustomer) before these hooks run.
import { defineActionClient } from '@opencloudcms/client';

/** What ./place-order.action.ts returns (not imported: that file is server code). */
interface PlaceOrderResult {
  code: string;
}

const vi = () => typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('vi');

export default defineActionClient<PlaceOrderResult>('place-order', {
  // false cancels: nothing is sent.
  beforeRun: async (req, ui) => ((await ui.confirm(vi() ? 'Xác nhận đặt hàng?' : 'Place this order?')) ? req : false),
  // Replaces the default (buttons: nothing): open the new order.
  onSuccess: (res, ui) => ui.navigate(`/account/orders/${encodeURIComponent(res.code)}`),
  onError: (err, ui) =>
    err.code === 'product_unavailable'
      ? ui.toast(vi() ? 'Sản phẩm này hiện không bán.' : 'This product is not available right now.', 'error')
      : ui.defaultBehaviour(),
});
