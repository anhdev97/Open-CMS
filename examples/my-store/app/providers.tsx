'use client';
// Client-side providers of the website. OpenCloudCmsProvider (@opencloudcms/client) gives client components
// useCustomer / useSignIn / useSignOut / useClient; signInPath is where signed-out customers are sent.
import type { ReactNode } from 'react';
import { OpenCloudCmsProvider } from '@opencloudcms/client';

export default function Providers({ children }: { children: ReactNode }) {
  return <OpenCloudCmsProvider signInPath="/account/login">{children}</OpenCloudCmsProvider>;
}
