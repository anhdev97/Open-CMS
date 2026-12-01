'use client';
// The header's account entry on the website (rendered by the HeaderAccount block). Needs <OpenCloudCmsProvider>
// (app/providers.tsx): signed out → a sign-in button that comes back to the current page; signed in → the customer's
// name linking to /account and a sign-out button; while the customer loads → a placeholder of the same size.
import { useClient, useCustomer, useSignIn, useSignOut } from '@opencloudcms/client';
import { accountLabel } from './account-label';

export interface AccountMenuProps {
  signInLabel: string;
  signOutLabel: string;
}

// Same height for every state, so the header does not move when the customer arrives.
const BOX = 'inline-flex h-9 items-center gap-3 text-sm';
const BUTTON =
  'inline-flex h-9 items-center rounded-md border border-(--ocms-color-line) px-3 font-medium text-(--ocms-color-ink) hover:border-(--ocms-color-accent) hover:bg-(--ocms-color-accent) hover:text-(--ocms-color-accent-ink)';

export function AccountMenu({ signInLabel, signOutLabel }: AccountMenuProps) {
  const client = useClient();
  const { customer, loading } = useCustomer();
  const signIn = useSignIn();
  const signOut = useSignOut();

  if (loading) {
    return (
      <span className={BOX} aria-hidden="true">
        <span className="h-9 w-24 rounded-md bg-(--ocms-color-line) opacity-40" />
      </span>
    );
  }
  if (!customer) {
    return (
      <span className={BOX}>
        {/* No argument: returnTo = location.pathname + location.search, so the shopper comes back to this page. */}
        <button type="button" className={BUTTON} onClick={() => signIn()}>
          {signInLabel}
        </button>
      </span>
    );
  }
  return (
    <span className={BOX}>
      <a href="/account" className="max-w-40 truncate font-medium text-(--ocms-color-ink) underline-offset-2 hover:underline">
        {accountLabel(customer)}
      </a>
      <button type="button" className={BUTTON} onClick={() => signOut().catch(() => client.auth.followRedirect({ redirectTo: '/' }))}>
        {signOutLabel}
      </button>
    </span>
  );
}
