'use client';
// The sign-in forms of /account/login (page.tsx hands over the interaction `uid`, or the `?error=` of a failed
// sign-in). Every call goes through @opencloudcms/client: client.auth.methods / otp / password, then followRedirect.
import { useEffect, useState, type FormEvent } from 'react';
import { useClient, useSignIn, type SignInMethods } from '@opencloudcms/client';
import { message, ui } from '../ui';

type Tab = 'otp' | 'password';

export default function LoginForms({ uid, error, returnTo }: { uid: string | null; error: string | null; returnTo: string }) {
  const signIn = useSignIn();
  if (!uid) {
    return (
      <main className={ui.page}>
        <h2>Sign in</h2>
        <div className="mt-6 space-y-4">
          <p className={ui.error}>{message(error ?? '')}</p>
          <button className={ui.button} onClick={() => signIn(returnTo)}>
            Try again
          </button>
        </div>
      </main>
    );
  }
  return <SignInForms uid={uid} />;
}

function SignInForms({ uid }: { uid: string }) {
  const client = useClient();
  const [methods, setMethods] = useState<SignInMethods | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('otp');

  useEffect(() => {
    client.auth
      .methods()
      .then((m) => {
        setMethods(m);
        setTab(m.email?.otp || m.phone?.otp ? 'otp' : 'password');
      })
      .catch((e: unknown) => setLoadError(message(e)));
  }, [client]);

  if (loadError) return <main className={ui.page}><p className={ui.error}>{loadError}</p></main>;
  if (!methods) return <main className={ui.page}><p className={ui.muted}>Loading…</p></main>;

  const kinds = (method: Tab) =>
    (['phone', 'email'] as const).filter((k) => methods[k]?.[method]).map((k) => (k === 'phone' ? 'phone number' : 'email'));
  const otpKinds = kinds('otp');
  const passwordKinds = kinds('password');
  const tabs: Tab[] = [...(otpKinds.length ? (['otp'] as const) : []), ...(passwordKinds.length ? (['password'] as const) : [])];

  return (
    <main className={ui.page}>
      <h2>Sign in</h2>
      <p className={`mt-3 ${ui.muted}`}>New here? Signing in with a code creates your account.</p>
      {tabs.length > 1 && (
        <div className="mt-8 flex gap-2" role="tablist">
          {tabs.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={`rounded-md px-3 py-1.5 text-sm ${tab === t ? 'bg-(--ocms-color-feature) font-medium' : 'opacity-70'}`}
              onClick={() => setTab(t)}
            >
              {t === 'otp' ? 'One-time code' : 'Password'}
            </button>
          ))}
        </div>
      )}
      <div className={`mt-4 ${ui.card}`}>
        {tabs.length === 0 ? (
          <p className={ui.error}>Sign-in is not available right now.</p>
        ) : tab === 'otp' ? (
          <OtpForm uid={uid} kinds={otpKinds} />
        ) : (
          <PasswordForm uid={uid} kinds={passwordKinds} />
        )}
      </div>
    </main>
  );
}

const placeholderOf = (kinds: string[]) => kinds.map((k, i) => (i === 0 ? k[0]!.toUpperCase() + k.slice(1) : k)).join(' or ');

function OtpForm({ uid, kinds }: { uid: string; kinds: string[] }) {
  const client = useClient();
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [sent, setSent] = useState(false);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function requestCode(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await client.auth.otp.request(uid, identifier);
      // The interaction already ended (expired, or signed in elsewhere): it says where to go.
      if ('redirectTo' in r) return client.auth.followRedirect(r);
      setBusy(false);
      setSent(true);
      setWait(Number(r.resendAfterSec ?? 60));
    } catch (err) {
      setBusy(false);
      setError(message(err));
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Success: stays busy while the browser follows the redirect.
      client.auth.followRedirect(await client.auth.otp.verify(uid, identifier, code.trim(), name.trim() || undefined));
    } catch (err) {
      setBusy(false);
      setError(message(err));
    }
  }

  if (!sent) {
    return (
      <form onSubmit={requestCode} className="space-y-4">
        <label className={ui.label}>
          {placeholderOf(kinds)}
          <input className={ui.input} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" required autoFocus />
        </label>
        {error && <p className={ui.error}>{error}</p>}
        <button className={ui.button} disabled={busy || !identifier.trim()}>
          Send me a code
        </button>
      </form>
    );
  }
  return (
    <form onSubmit={verify} className="space-y-4">
      <p className={ui.muted}>
        If <strong>{identifier}</strong> can sign in, a 6-digit code is on its way.{' '}
        <button type="button" className={ui.link} onClick={() => { setSent(false); setCode(''); setError(null); }}>
          Change
        </button>
      </p>
      <label className={ui.label}>
        Code
        <input className={ui.input} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={16} required autoFocus />
      </label>
      <label className={ui.label}>
        Your name <span className={ui.muted}>(optional, for a new account)</span>
        <input className={ui.input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={200} />
      </label>
      {error && <p className={ui.error}>{error}</p>}
      <div className="flex items-center gap-4">
        <button className={ui.button} disabled={busy || !code.trim()}>
          Sign in
        </button>
        <button type="button" className={`${ui.link} text-sm disabled:opacity-50`} disabled={busy || wait > 0} onClick={() => requestCode()}>
          {wait > 0 ? `Resend in ${wait}s` : 'Resend code'}
        </button>
      </div>
    </form>
  );
}

function PasswordForm({ uid, kinds }: { uid: string; kinds: string[] }) {
  const client = useClient();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      client.auth.followRedirect(await client.auth.password.signIn(uid, identifier, password));
    } catch (err) {
      setBusy(false);
      setError(message(err));
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className={ui.label}>
        {placeholderOf(kinds)}
        <input className={ui.input} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" required autoFocus />
      </label>
      <label className={ui.label}>
        Password
        <input className={ui.input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      </label>
      {error && <p className={ui.error}>{error}</p>}
      <button className={ui.button} disabled={busy || !identifier.trim() || !password}>
        Sign in
      </button>
      <p className={ui.muted}>No password yet? Sign in with a one-time code, then set one on your account page.</p>
    </form>
  );
}
