'use client';
// The header's account entry on the website (rendered by the HeaderAccount block). Uses <OpenCloudCmsProvider>
// (app/providers.tsx): signed out → a sign-in button that comes back to the current page; signed in → the customer's
// name linking to /account and a sign-out button; while the customer loads → a placeholder of the same size. Without a
// provider (rendered somewhere else, e.g. an admin canvas) it shows the static signed-out preview instead of failing.
import { Component, type ReactNode } from 'react';
import { useClient, useCustomer, useSignIn, useSignOut } from '@opencloudcms/client';
import { accountLabel } from './account-label';

export interface AccountMenuProps {
  signInLabel: string;
  signOutLabel: string;
}

// Same height for every state, and the placeholder as wide as the sign-in button (min-w-24), so the header does not
// move when the customer arrives.
const BOX = 'inline-flex h-9 items-center gap-3 text-sm';
const BUTTON =
  'inline-flex h-9 min-w-24 items-center justify-center rounded-md border border-(--ocms-color-line) px-3 font-medium text-(--ocms-color-ink) hover:border-(--ocms-color-accent) hover:bg-(--ocms-color-accent) hover:text-(--ocms-color-accent-ink)';

/** What the editor and a provider-less render show: the signed-out button, inert. */
export function AccountMenuPreview({ signInLabel }: Pick<AccountMenuProps, 'signInLabel'>) {
  return (
    <span className={BOX}>
      <span className={BUTTON}>{signInLabel}</span>
    </span>
  );
}

/** Falls back to the preview when the live menu throws (no OpenCloudCmsProvider above it). */
class PreviewOnError extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function AccountMenu(props: AccountMenuProps) {
  return (
    <PreviewOnError fallback={<AccountMenuPreview signInLabel={props.signInLabel} />}>
      <LiveAccountMenu {...props} />
    </PreviewOnError>
  );
}

function LiveAccountMenu({ signInLabel, signOutLabel }: AccountMenuProps) {
  const client = useClient();
  const { customer, loading } = useCustomer();
  const signIn = useSignIn();
  const signOut = useSignOut();

  if (loading) {
    return (
      <span className={BOX} aria-hidden="true">
        <span className="h-9 min-w-24 rounded-md bg-(--ocms-color-line) opacity-40" />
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
