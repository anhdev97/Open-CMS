'use client';
// The signed-in customer's page: profile, a quick order form (until the shop has a cart), their orders, password
// set/change, sign out. Not signed in → the site's sign-in (/api/customer/auth/login), back here afterwards.
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorMessage, formatMoney, getJson, patchJson, postJson, signIn, ui, type Me, type Money, type OrderView } from './client';

export default function AccountPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    const r = await getJson<{ data: OrderView[] }>('/api/store/orders');
    if (r.status === 401) return signIn('/account');
    if (r.status !== 200) return setError(errorMessage(r));
    setOrders(r.body.data);
  }, []);

  useEffect(() => {
    getJson<Me>('/api/customer/auth/me').then((r) => {
      if (r.status === 401) return signIn('/account');
      if (r.status !== 200) return setError(errorMessage(r));
      setMe(r.body);
      void loadOrders();
    });
  }, [loadOrders]);

  async function signOut() {
    const r = await postJson<{ redirectTo: string }>('/api/customer/auth/logout');
    window.location.assign(r.status === 200 ? r.body.redirectTo : '/');
  }

  if (error) return <main className={ui.page}><p className={ui.error}>{error}</p></main>;
  if (!me) return <main className={ui.page}><p className={ui.muted}>Loading…</p></main>;

  return (
    <main className={`${ui.page} space-y-10`}>
      <header className="flex items-start justify-between gap-4">
        <div>
          <h2>Your account</h2>
          <p className={`mt-2 ${ui.muted}`}>{me.identifiers.map((i) => i.value).join(' · ')}</p>
        </div>
        <button className={`${ui.link} text-sm`} onClick={signOut}>
          Sign out
        </button>
      </header>

      <Profile me={me} onSaved={setMe} />
      <QuickOrder onOrdered={loadOrders} />

      <section>
        <h3>Your orders</h3>
        {orders === null ? (
          <p className={`mt-3 ${ui.muted}`}>Loading…</p>
        ) : orders.length === 0 ? (
          <p className={`mt-3 ${ui.muted}`}>No orders yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-(--ocms-color-line) border-y border-(--ocms-color-line)">
            {orders.map((o) => (
              <li key={o.code} className="flex items-center justify-between py-3">
                <Link className={ui.link} href={`/account/orders/${encodeURIComponent(o.code)}`}>
                  {o.code}
                </Link>
                <span className={ui.muted}>{new Date(o.createdAt).toLocaleDateString()}</span>
                <span className="text-sm">{o.orderStatus}</span>
                <span className="font-medium">{formatMoney(o.total)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <PasswordForm />
    </main>
  );
}

function Profile({ me, onSaved }: { me: Me; onSaved: (me: Me) => void }) {
  const [name, setName] = useState(me.name ?? '');
  const [state, setState] = useState<{ busy?: boolean; error?: string; saved?: boolean }>({});

  async function save(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    const r = await patchJson<Me>('/api/customer/account', { name: name.trim() || null });
    if (r.status !== 200) return setState({ error: errorMessage(r) });
    onSaved({ ...me, name: r.body.name });
    setState({ saved: true });
  }

  return (
    <form onSubmit={save} className={`${ui.card} space-y-3`}>
      <label className={ui.label}>
        Name
        <input className={ui.input} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="name" />
      </label>
      {state.error && <p className={ui.error}>{state.error}</p>}
      <div className="flex items-center gap-3">
        <button className={ui.button} disabled={state.busy}>Save</button>
        {state.saved && <span className={ui.muted}>Saved.</span>}
      </div>
    </form>
  );
}

interface ProductRow {
  documentId: string;
  name: string | null;
  price: Money | null;
  active: boolean | null;
}

/**
 * Picks products from the public content API and orders them. Only ids and quantities are sent: the server reads
 * the prices of the published products itself.
 */
function QuickOrder({ onOrdered }: { onOrdered: () => void }) {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [state, setState] = useState<{ busy?: boolean; error?: string; placed?: string }>({});

  useEffect(() => {
    getJson<{ data: ProductRow[] }>('/api/content/product?limit=50').then((r) => {
      if (r.status === 200) setProducts(r.body.data.filter((p) => p.price && p.active !== false));
    });
  }, []);

  const items = Object.entries(qty)
    .filter(([, q]) => q > 0)
    .map(([productId, q]) => ({ productId, qty: q }));

  async function order(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    const r = await postJson<OrderView>('/api/store/orders', { items });
    if (r.status === 401) return signIn('/account');
    if (r.status !== 201) return setState({ error: errorMessage(r) });
    setQty({});
    setState({ placed: r.body.code });
    onOrdered();
  }

  if (!products.length) return null;
  return (
    <form onSubmit={order} className={`${ui.card} space-y-4`}>
      <h3>Quick order</h3>
      <ul className="space-y-2">
        {products.map((p) => (
          <li key={p.documentId} className="flex items-center justify-between gap-4">
            <span>{p.name}</span>
            <span className="flex items-center gap-3">
              <span className={ui.muted}>{formatMoney(p.price)}</span>
              <input
                aria-label={`Quantity of ${p.name ?? 'product'}`}
                className={`${ui.input} mt-0 w-20`}
                type="number"
                min={0}
                max={99}
                value={qty[p.documentId] ?? 0}
                onChange={(e) => setQty({ ...qty, [p.documentId]: Math.max(0, Math.min(99, Math.trunc(Number(e.target.value) || 0))) })}
              />
            </span>
          </li>
        ))}
      </ul>
      {state.error && <p className={ui.error}>{state.error}</p>}
      {state.placed && <p className={ui.muted}>Order {state.placed} placed.</p>}
      <button className={ui.button} disabled={state.busy || items.length === 0}>
        Place order
      </button>
    </form>
  );
}

/** Set a password (none yet: leave "current" empty) or change it (current password required). */
function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [state, setState] = useState<{ busy?: boolean; error?: string; saved?: boolean }>({});

  async function save(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    const r = await postJson('/api/customer/account/password', { ...(current ? { currentPassword: current } : {}), newPassword: next });
    if (r.status !== 204) return setState({ error: errorMessage(r) });
    setCurrent('');
    setNext('');
    setState({ saved: true });
  }

  return (
    <form onSubmit={save} className={`${ui.card} space-y-3`}>
      <h3>Password</h3>
      <p className={ui.muted}>
        Set a password to sign in with your phone number or email and a password. Leave the current password empty if you
        have none yet.
      </p>
      <label className={ui.label}>
        Current password
        <input className={ui.input} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
      </label>
      <label className={ui.label}>
        New password
        <input className={ui.input} type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />
      </label>
      {state.error && <p className={ui.error}>{state.error}</p>}
      <div className="flex items-center gap-3">
        <button className={ui.button} disabled={state.busy || !next}>Save password</button>
        {state.saved && <span className={ui.muted}>Password saved.</span>}
      </div>
    </form>
  );
}
