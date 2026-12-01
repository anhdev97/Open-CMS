'use client';
// One of the signed-in customer's orders. Another customer's order answers 404, exactly like an unknown code.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorMessage, formatMoney, getJson, signIn, ui, type OrderView } from '../../client';

export default function OrderPage() {
  const { code } = useParams<{ code: string }>();
  const [order, setOrder] = useState<OrderView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getJson<OrderView>(`/api/store/orders/${encodeURIComponent(code)}`)
      .then((r) => {
        if (r.status === 401) return signIn(`/account/orders/${encodeURIComponent(code)}`);
        if (r.status === 404) return setError('Order not found.');
        if (r.status !== 200) return setError(errorMessage(r));
        setOrder(r.body);
      })
      .catch(() => setError(errorMessage('')));
  }, [code]);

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
              {new Date(order.createdAt).toLocaleString()} · {order.orderStatus}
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
