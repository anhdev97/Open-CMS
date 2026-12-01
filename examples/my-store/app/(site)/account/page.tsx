'use client';
// The signed-in customer's page: profile, add an email or phone, a quick order form (until the shop has a cart),
// their orders, password set/change, sign out. Not signed in → the site's sign-in (/api/customer/auth/login), back here
// afterwards. The customer comes from useCustomer() (one /api/customer/auth/me per page load, shared with the header).
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { isApiError, useClient, useCustomer, useSignIn, useSignOut, utils, type Customer } from '@opencloudcms/client';
import { cms } from '@/generated/client';
import type { Product } from '@/generated/types';
import { formatMoney, LOCALE, message, ui, type OrderView } from './ui';

/** A failed call: 401 → sign in again and come back to /account; anything else → its message. */
function useFailure(setError: (m: string) => void) {
  const signIn = useSignIn();
  return useCallback(
    (e: unknown) => {
      if (isApiError(e) && e.status === 401) signIn('/account');
      else setError(message(e));
    },
    [signIn, setError],
  );
}

export default function AccountPage() {
  const client = useClient();
  const { customer, loading, refresh } = useCustomer();
  const signIn = useSignIn();
  const signOut = useSignOut();
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const failed = useFailure(setError);
  // True once this page is being left (Sign out here, or any navigation such as the header's sign-out): a customer
  // gone `null` then is that sign-out, which navigates by itself, not a reason to start a sign-in.
  const leaving = useRef(false);
  useEffect(() => {
    const leave = () => {
      leaving.current = true;
    };
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, []);

  const loadOrders = useCallback(() => {
    client
      .request<{ data: OrderView[] }>('GET', '/api/store/orders')
      .then((r) => setOrders(r.data))
      .catch(failed);
  }, [client, failed]);

  const id = customer?.id;
  useEffect(() => {
    if (loading) return;
    if (id) return loadOrders();
    if (leaving.current) return;
    // No customer: signed out, or the provider's me() failed (5xx, network). Ask once more to tell them apart.
    client.auth
      .me()
      .then((c) => (c ? refresh() : leaving.current ? undefined : signIn('/account')))
      .catch((e: unknown) => setError(message(e)));
  }, [loading, id, client, refresh, signIn, loadOrders]);

  function onSignOut() {
    leaving.current = true;
    signOut().catch(() => client.auth.followRedirect({ redirectTo: '/' }));
  }

  if (error) return <main className={ui.page}><p className={ui.error}>{error}</p></main>;
  if (!customer) return <main className={ui.page}><p className={ui.muted}>Loading…</p></main>;

  return (
    <main className={`${ui.page} space-y-10`}>
      <header className="flex items-start justify-between gap-4">
        <div>
          <h2>Your account</h2>
          <p className={`mt-2 ${ui.muted}`}>{customer.identifiers.map((i) => i.value).join(' · ')}</p>
        </div>
        <button className={`${ui.link} text-sm`} onClick={onSignOut}>
          Sign out
        </button>
      </header>

      <Profile customer={customer} />
      <AddIdentifier />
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
                <span className={ui.muted}>{utils.formatDate(o.createdAt, LOCALE)}</span>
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

function Profile({ customer }: { customer: Customer }) {
  const client = useClient();
  const { refresh } = useCustomer();
  const [name, setName] = useState(customer.name ?? '');
  const [state, setState] = useState<{ busy?: boolean; error?: string; saved?: boolean }>({});

  async function save(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    try {
      await client.account.update({ name: name.trim() || null });
      setState({ saved: true });
      await refresh().catch(() => undefined);
    } catch (err) {
      setState({ error: message(err) });
    }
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

/**
 * Picks products from the public content API (the typed `cms` client of src/generated) and orders them. Only ids
 * and quantities are sent: the server reads the prices of the published products itself.
 */
function QuickOrder({ onOrdered }: { onOrdered: () => void }) {
  const client = useClient();
  const signIn = useSignIn();
  const [products, setProducts] = useState<Product[]>([]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [state, setState] = useState<{ busy?: boolean; error?: string; placed?: string }>({});

  useEffect(() => {
    cms.product
      .list({ limit: 50 })
      .then((r) => setProducts(r.data.filter((p) => p.price && p.active !== false)))
      .catch(() => setProducts([]));
  }, []);

  const items = Object.entries(qty)
    .filter(([, q]) => q > 0)
    .map(([productId, q]) => ({ productId, qty: q }));

  async function order(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    try {
      const placed = await client.request<OrderView>('POST', '/api/store/orders', { body: { items } });
      setQty({});
      setState({ placed: placed.code });
      onOrdered();
    } catch (err) {
      if (isApiError(err) && err.status === 401) return signIn('/account');
      setState({ error: message(err) });
    }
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

/**
 * Adds an email or phone number: client.account.identifiers.add sends a code to it, then identifiers.verify adds it,
 * verified. Afterwards the customer can also sign in with it (and a password).
 */
function AddIdentifier() {
  const client = useClient();
  const signIn = useSignIn();
  const { refresh } = useCustomer();
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; added?: boolean }>({});

  async function send(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    try {
      await client.account.identifiers.add(identifier);
      setSent(true);
      setState({});
    } catch (err) {
      if (isApiError(err) && err.status === 401) return signIn('/account');
      setState({ error: message(err) });
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    try {
      await client.account.identifiers.verify(identifier, code);
      setIdentifier('');
      setCode('');
      setSent(false);
      setState({ added: true });
      await refresh().catch(() => undefined);
    } catch (err) {
      // A wrong code answers invalid_code; only a lost session sends the customer to sign in again.
      if (isApiError(err) && err.status === 401 && err.code === 'unauthenticated') return signIn('/account');
      setState({ error: message(err) });
    }
  }

  return (
    <form onSubmit={sent ? verify : send} className={`${ui.card} space-y-3`}>
      <h3>Add an email or phone number</h3>
      <label className={ui.label}>
        Email or phone number
        <input
          className={ui.input}
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          disabled={sent}
          autoComplete="email"
          required
        />
      </label>
      {sent && (
        <label className={ui.label}>
          Code
          <input className={ui.input} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required />
        </label>
      )}
      {state.error && <p className={ui.error}>{state.error}</p>}
      <div className="flex items-center gap-3">
        <button className={ui.button} disabled={state.busy || !identifier || (sent && !code)}>
          {sent ? 'Verify and add' : 'Send code'}
        </button>
        {sent && (
          <button type="button" className={`${ui.link} text-sm`} onClick={() => { setSent(false); setCode(''); setState({}); }}>
            Use another
          </button>
        )}
        {state.added && <span className={ui.muted}>Added.</span>}
      </div>
    </form>
  );
}

/** Set a password (none yet: leave "current" empty) or change it (current password required). */
function PasswordForm() {
  const client = useClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [state, setState] = useState<{ busy?: boolean; error?: string; saved?: boolean }>({});

  async function save(e: FormEvent) {
    e.preventDefault();
    setState({ busy: true });
    try {
      await (current ? client.account.password.change(current, next) : client.account.password.set(next));
      setCurrent('');
      setNext('');
      setState({ saved: true });
    } catch (err) {
      setState({ error: message(err) });
    }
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
