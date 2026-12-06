'use client';
// Browser halves of the page actions, mounted once: <OpenCloudCmsProvider actions={clientActions}> in
// app/providers.tsx. Actions without a client half (contact-submit) use the runner's default behaviour.
// Browser-only (Next-compiled, excluded from tsconfig.server.json): import only *.client.ts files here.
import placeOrder from './place-order.client';

export const clientActions = [placeOrder];
