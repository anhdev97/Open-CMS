// Customer sign-in page (auth.storefront.loginPath, default /account/login). The provider sends the browser here
// with `?uid=<interaction>`; the forms (login-forms.tsx) post to the interaction routes through the SDK and follow
// the `redirectTo` they answer (back into the provider, then to the BFF callback, then to `returnTo`).
// Opened without a uid (a link, a bookmark, the page action runner's `?returnTo=`), it redirects on the server to the
// BFF sign-in first, which comes back here with a uid. With `?error=` (a failed sign-in) it shows the error instead,
// and "Try again" goes back to `returnTo` (default /account).
import { redirect } from 'next/navigation';
import { utils } from '@opencloudcms/client';
import LoginForms from './login-forms';

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string | undefined => (typeof v === 'string' && v ? v : undefined);

export default async function LoginPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const uid = one(params.uid);
  const error = one(params.error);
  const returnTo = utils.safeReturnTo(one(params.returnTo) ?? (error ? '/account' : '/'));
  if (!uid && !error) redirect(`/api/customer/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  return <LoginForms uid={uid ?? null} error={error ?? null} returnTo={returnTo} />;
}
