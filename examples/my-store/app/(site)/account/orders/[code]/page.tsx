'use client';
// One of the signed-in customer's orders. Another customer's order answers 404, exactly like an unknown code.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { isApiError, useClient, useSignIn, utils } from '@opencloudcms/client';
import { formatMoney, LOCALE, message, ui, type OrderView } from '../../ui';

export default function OrderPage() {
  const { code } = useParams<{ code: string }>();
  const client = useClient();
  const signIn = useSignIn();
  const [order, setOrder] = useState<OrderView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client
      .request<OrderView>('GET', `/api/store/orders/${encodeURIComponent(code)}`)
      .then(setOrder)
      .catch((e: unknown) => {
        if (isApiError(e) && e.status === 401) return signIn(`/account/orders/${encodeURIComponent(code)}`);
        if (isApiError(e) && e.status === 404) return setError('Order not found.');
        setError(message(e));
      });
  }, [client, signIn, code]);

  return (
    <main className={`${ui.page} space-y-6`}>
      <Link className={`${ui.link} text-sm`} href="/account">
        ← Your account
      </Link>
      {error ? (
        <p className={ui.error}>{error}</p>
      ) : !order ? (
        <p className={ui.muted}>Loading…</p>
      ) : (
        <>
          <header>
            <h2>Order {order.code}</h2>
            <p className={`mt-2 ${ui.muted}`}>
              {utils.formatDate(order.createdAt, LOCALE, 'datetime')} · {order.orderStatus}
            </p>
          </header>
          <ul className="divide-y divide-(--ocms-color-line) border-y border-(--ocms-color-line)">
            {(order.items ?? []).map((i) => (
              <li key={i.productId} className="flex justify-between py-3">
                <span>
                  {i.quantity} × {i.name ?? i.sku}
                </span>
                <span>{formatMoney({ amount: i.price.amount * i.quantity, currency: i.price.currency })}</span>
              </li>
            ))}
          </ul>
          <p className="flex justify-between font-medium">
            <span>Total</span>
            <span>{formatMoney(order.total)}</span>
          </p>
        </>
      )}
    </main>
  );
}
