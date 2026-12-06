import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, UnprocessableEntityException } from '@nestjs/common';
import { CurrentCustomer, CustomerAuth, EntriesService, PrivateEntriesService, type RequestCustomer } from '@opencloudcms/core';
import type { Order, Product } from '../generated';
import { newOrderCode, parseOrderBody, priceOrder, type Result } from './order-pricing';

/** The fields of an order a customer sees (no invoice id, no internal metadata). */
type OrderView = Pick<Order, 'code' | 'orderStatus' | 'items' | 'total' | 'createdAt'>;

const view = (o: Order): OrderView => ({
  code: o.code,
  orderStatus: o.orderStatus,
  items: o.items,
  total: o.total,
  createdAt: o.createdAt,
});

function unprocessable(r: Extract<Result<object>, { ok: false }>): never {
  throw new UnprocessableEntityException({ code: r.code, message: r.message, issues: r.issues });
}

/**
 * The storefront checkout (`/api/store/**`: a project's own customer routes; `/api/customer/**` belongs to
 * @opencloudcms/oauth2). `@CustomerAuth()`: the site's `oc_customer` cookie or a mobile/web bearer token, never an
 * admin session. The owner is always the signed-in customer and prices always come from the published products:
 * nothing in the request body can change either. Every answer is a customer's own data: `Cache-Control: no-store`.
 */
@CustomerAuth()
@Controller('api/store/orders')
export class OrdersController {
  constructor(
    @Inject(EntriesService) private readonly entries: EntriesService,
    @Inject(PrivateEntriesService) private readonly orders: PrivateEntriesService,
  ) {}

  /** `{ items: { productId, qty }[] }` → 201 the new order (status `pending`). */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@CurrentCustomer() customer: RequestCustomer, @Body() body: unknown): Promise<OrderView> {
    const parsed = parseOrderBody(body);
    if (!parsed.ok) unprocessable(parsed);

    const ids = [...new Set(parsed.items.map((i) => i.productId))];
    // Published versions only: a draft price or an unpublished product never reaches an order.
    const { data } = await this.entries.list('product', {
      status: 'published',
      filter: { 'documentId[in]': ids.join(',') },
      limit: 100,
    });
    const priced = priceOrder(parsed.items, data as unknown as Product[]);
    if (!priced.ok) unprocessable(priced);

    const { data: order } = await this.orders.create(
      'order',
      {
        code: newOrderCode(),
        orderStatus: 'pending',
        items: priced.items,
        total: priced.total,
        customerId: customer.id,
      },
      // ctx.actor of the order hooks (src/extensions/order/order.hooks.ts) is this customer.
      { customer: { id: customer.id } },
    );
    return view(order as unknown as Order);
  }

  /** The caller's orders, newest first. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentCustomer() customer: RequestCustomer): Promise<{ data: OrderView[] }> {
    const { data } = await this.orders.list('order', {
      filter: { customerId: customer.id },
      sort: 'createdAt:desc',
      limit: 100,
    });
    return { data: (data as unknown as Order[]).map(view) };
  }

  /** One of the caller's orders; another customer's order (or an unknown code) is 404, never 403. */
  @Get(':code')
  @Header('Cache-Control', 'no-store')
  async one(@CurrentCustomer() customer: RequestCustomer, @Param('code') code: string): Promise<OrderView> {
    const { data } = await this.orders.list('order', { filter: { code, customerId: customer.id }, limit: 1 });
    const order = data[0] as unknown as Order | undefined;
    if (!order) throw new NotFoundException({ code: 'not_found', message: 'Order not found' });
    return view(order);
  }
}
