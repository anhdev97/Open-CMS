import authHooks from './auth.hooks';
import orderHooks from './order/order.hooks';
import productHooks from './product/product.hooks';

export const hooks = [productHooks, orderHooks];
export { authHooks };
