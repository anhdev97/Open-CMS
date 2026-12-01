// Pure order logic of the checkout (src/store/orders.controller.ts): request validation, pricing from published
// products and order codes. No Nest, no database: unit-tested in test/order-pricing.test.ts.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export interface Money {
  amount: number;
  currency: string;
}

/** What a client may send: product ids and quantities only. Prices, totals and the owner are the server's. */
export const orderBodySchema = z
  .object({
    items: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            qty: z.number().int().min(1).max(99),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

export type OrderLine = z.infer<typeof orderBodySchema>['items'][number];

export type Result<T> = ({ ok: true } & T) | { ok: false; code: string; message: string; issues?: unknown[] };

export function parseOrderBody(body: unknown): Result<{ items: OrderLine[] }> {
  const r = orderBodySchema.safeParse(body);
  if (!r.success) {
    return {
      ok: false,
      code: 'validation_failed',
      message: 'Invalid order',
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  return { ok: true, items: r.data.items };
}

/** The published product fields pricing needs. */
export interface PricedProduct {
  documentId: string;
  name: string | null;
  slug: string | null;
  price: Money | null;
  active: boolean | null;
}

/** One stored order line (the `items` JSON of an order): a copy of the product at the time of the order. */
export interface StoredOrderItem {
  productId: string;
  sku: string | null;
  name: string | null;
  quantity: number;
  price: Money;
}

/** Amounts are stored as numeric(19, 4): keep 4 decimals and drop float noise (0.1 * 3). */
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Prices `lines` with `published` (the published versions of the ordered products). Repeated products are merged.
 * A product absent from `published` (unknown, draft only, unpublished), marked `active: false` or without a price is
 * refused, and so is an order mixing currencies.
 */
export function priceOrder(
  lines: OrderLine[],
  published: PricedProduct[],
): Result<{ items: StoredOrderItem[]; total: Money }> {
  const qty = new Map<string, number>();
  for (const l of lines) qty.set(l.productId, (qty.get(l.productId) ?? 0) + l.qty);

  const byId = new Map(published.map((p) => [p.documentId, p]));
  const items: StoredOrderItem[] = [];
  for (const [productId, quantity] of qty) {
    if (quantity > 99) return { ok: false, code: 'validation_failed', message: 'At most 99 of a product per order' };
    const p = byId.get(productId);
    if (!p || p.active === false || !p.price || typeof p.price.amount !== 'number') {
      return { ok: false, code: 'product_unavailable', message: `Product ${productId} is not available` };
    }
    items.push({ productId, sku: p.slug, name: p.name, quantity, price: { amount: p.price.amount, currency: p.price.currency } });
  }

  const currency = items[0]!.price.currency;
  if (items.some((i) => i.price.currency !== currency)) {
    return { ok: false, code: 'mixed_currency', message: 'All products of an order must have the same currency' };
  }
  const amount = round4(items.reduce((sum, i) => sum + i.price.amount * i.quantity, 0));
  return { ok: true, items, total: { amount, currency } };
}

// Crockford base32: no I, L, O, U (easy to read out over the phone).
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `MS-<yymmdd>-<6 random chars>`, e.g. `MS-261201-7K3QZD` (32^6 ≈ 10^9 codes a day; `code` is unique). */
export function newOrderCode(at: Date = new Date()): string {
  const d = at.toISOString().slice(2, 10).replace(/-/g, '');
  const rand = Array.from(randomBytes(6), (b) => ALPHABET[b % 32]).join('');
  return `MS-${d}-${rand}`;
}
