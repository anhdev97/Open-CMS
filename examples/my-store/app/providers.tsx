'use client';
// Client-side providers of the website. OpenCloudCmsProvider (@opencloudcms/client) gives client components
// useCustomer / useSignIn / useSignOut / useClient / useAction; signInPath is where signed-out customers are sent;
// actions are the browser halves of the page actions (src/actions/client.ts: confirm, then open the new order).
import type { ReactNode } from 'react';
import { OpenCloudCmsProvider } from '@opencloudcms/client';
import { clientActions } from '@/actions/client';

export default function Providers({ children }: { children: ReactNode }) {
  return (
    <OpenCloudCmsProvider signInPath="/account/login" actions={clientActions}>
      {children}
    </OpenCloudCmsProvider>
  );
}
