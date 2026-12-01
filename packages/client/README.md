# @opencloudcms/client

Storefront SDK for OpenCloudCMS: the API client, customer sign-in and account calls, React hooks, Next.js server
helpers, a typed content client (generated) and small utilities. **One import path**, `@opencloudcms/client`, with
conditional builds:

| Condition      | File                   | Used by                                                     |
| -------------- | ---------------------- | ----------------------------------------------------------- |
| `react-server` | `dist/esm/server.js`   | Next server components and route handlers (no hooks/context) |
| `import`       | `dist/esm/index.js`    | browser / client components (`'use client'`), ESM           |
| `require`      | `dist/cjs/index.js`    | CommonJS (the NestJS server, which loads `src/blocks`)      |

Built with `tsc` twice (ESM and CJS); per-file `'use client'` directives are kept (no single-file bundle). The SDK
depends on no Nest, Kysely or `@opencloudcms/core`; `react` and `next` are optional peer dependencies. The admin SPA
does not use it.

## Server or client: what to use where

| Where                                         | Customer                                   | Content                                       | Calls                                          |
| --------------------------------------------- | ------------------------------------------ | --------------------------------------------- | ---------------------------------------------- |
| Server component / route handler (`react-server`) | `getCustomer()`, `requireCustomer()`   | `cms.product.list()` (bound to `publicClient()`), `publicClient().content` | `serverClient().request()` (forwards the cookie) |
| Client component (`'use client'`)             | `useCustomer()`, `useSignIn()`, `useSignOut()` | `cms.product.list()` (same-origin client)  | `useClient().request()` / `.auth` / `.account` |
| Anywhere else (scripts, React Native, another domain) | `createClient({ baseUrl, auth: 'bearer', getAccessToken }).auth.me()` | `cms.with(client)` / `client.content` | `client.request()`                    |

Hooks called in a server component throw a clear error **when called** (never at import time). In the browser build
`serverClient` / `publicClient` / `getCustomer` / `requireCustomer` are stubs that throw when called, so `next/headers`
never enters the browser bundle.

## Setup in a Next app

```tsx
// app/providers.tsx
'use client';
import type { ReactNode } from 'react';
import { OpenCloudCmsProvider } from '@opencloudcms/client';

export default function Providers({ children }: { children: ReactNode }) {
  return <OpenCloudCmsProvider signInPath="/account/login">{children}</OpenCloudCmsProvider>;
}
```

```tsx
// app/(site)/layout.tsx (server component)
<body><Providers>{children}</Providers></body>
```

`opencloudcms init` writes both. `<OpenCloudCmsProvider client? signInPath? initialCustomer? actions?>`:

- `client` — defaults to a same-origin cookie client (`createClient()`).
- `signInPath` — where signed-out customers are sent by page actions (default `/account/login`; that page redirects
  to the BFF sign-in when opened without an interaction `uid`, see `examples/my-store/app/(site)/account/login`).
- `initialCustomer` — a server-fetched customer (`await getCustomer()`), or `null`: then no client-side `me()` call.
- `actions` — client-side page action definitions (page actions).

## Core client

```ts
import { createClient, errorMessage, isApiError } from '@opencloudcms/client';

const client = createClient({
  baseUrl: '',            // default: same origin as the page
  auth: 'cookie',         // default; or 'bearer' (below)
  locale: 'vi-VN',        // `locale` query on content calls and Accept-Language
  fetch,                  // injectable (tests, React Native)
  headers: {},            // extra headers on every request
  messages: { out_of_stock: { 'en-US': 'Sold out', 'vi-VN': 'Hết hàng' } },
});

try {
  const order = await client.request<{ code: string }>('POST', '/api/store/orders', { body: { items } });
} catch (e) {
  if (isApiError(e) && e.status === 401) client.auth.signIn();
  else alert(errorMessage(e, 'vi-VN', client.options.messages));
}
```

- `client.request<T>(method, path, { body?, query?, headers?, signal?, cache?, next? })` — JSON in and out; the way
  to call a project's own routes (e.g. `/api/store/**`). Cookie mode sends `credentials: 'same-origin'`
  (`'include'` when `baseUrl` is another origin).
- Non-2xx responses throw `ApiError { status, code, message, issues?, details? }` from
  `{ error: { code, message, issues } }` (`http_<status>` for other bodies, `network_error` with status 0 when the
  request cannot be sent). `isApiError(e)` also recognises errors from another copy of the SDK.
- `errorMessage(err | code, locale?, messages?)` — en-US / vi-VN texts for `invalid_identifier`,
  `identifier_kind_disabled`, `method_disabled`, `invalid_code`, `invalid_credentials`, `account_disabled`,
  `rate_limited`, `weak_password`, `validation_failed`, `unauthenticated`, `login_expired`, `invalid_state`,
  `unknown_action`, `action_failed`, `network_error`; `messages` overrides or adds codes; anything else gets a
  generic text. A locale starting with `vi` uses vi-VN, everything else en-US. A client's own `messages` option is
  kept on `client.options.messages` for this third argument.
- `ErrorMessages` (type) — texts by code, then by locale:
  `Partial<Record<string, Partial<Record<'en-US' | 'vi-VN', string>>>>`, e.g.
  `{ out_of_stock: { 'en-US': 'Sold out', 'vi-VN': 'Hết hàng' } }`. A code with only an en-US text uses it for every
  locale (a built-in vi-VN text of the same code still wins in vi-VN).

### Bearer mode

For a mobile app or a storefront on another domain that signs customers in itself (OAuth2 PKCE with the
`opencloudcms-storefront-mobile` / `opencloudcms-storefront-web` clients):

```ts
const client = createClient({
  baseUrl: 'https://shop.example.com',
  auth: 'bearer',
  getAccessToken: async () => (await storage.get('access_token')) ?? null, // null → no Authorization header
});
const me = await client.auth.me();
```

The SDK only adds `Authorization: Bearer <token>`, and only to `baseUrl`'s origin; it never stores, refreshes or
exposes tokens. `auth.signIn()` throws `ApiError('unsupported_in_bearer_mode')` (the app runs its own OAuth flow).
Cookie mode never exposes a token either: the `oc_customer` cookie is httpOnly.

## Content

```ts
await client.content.list('product', { filter: { active: true, brand: { in: [a, b] } }, sort: 'createdAt:desc', limit: 12 });
await client.content.get('product', documentId);        // null on 404
await client.content.bySlug('product', 'linen-shirt');  // null when none
await client.content.byIds('product', ids);             // chunks of 100, order kept, missing ids left out
await client.assets.byIds(assetIds);                    // [{ id, url, alt?, width?, height? }]
```

`opencloudcms generate` writes the typed version, `src/generated/client.ts` (public content types only):

```ts
import { cms } from '@/generated/client';
const p = await cms.product.bySlug('linen-shirt');      // Product | null
await cms.with(serverClient()).product.list({ filter: { brand: id } });
```

`cms` is `createContentApi<{ product: Product; … }>()`. Call `createContentApi<M>(client?)` yourself for a typed
API over your own map of content types (`M` maps each API id to its entry type), bound to `client` or, without one,
to the default client; `.with(client)` returns the same API bound to another client. Each type has `list(o?)`
(filters typed by the entry's field names), `get(documentId, o?)`, `bySlug(slug, o?)` and `byIds(ids, o?)`, with
the same behaviour as `client.content`.

```ts
import { createContentApi } from '@opencloudcms/client';
import type { Product } from './generated/types';
const shop = createContentApi<{ product: Product }>(myClient);
const { data } = await shop.product.list({ filter: { featured: true }, limit: 4 }); // Product[]
```

`cms` uses the default client chosen per call: on the server (no `window`) the loopback `publicClient()`, in the
browser a same-origin cookie client. `setDefaultClientFactory(fn)` overrides it (tests).

## Customer sign-in (`client.auth`)

| Call                                              | What it does                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| `me()`                                            | `Customer` (`{ id, name, identifiers: [{ id, kind, value, verified }] }`), `null` when signed out |
| `methods()`                                       | the sign-in methods the admin turned on: `{ email, phone }`, each `{ otp, password }` or `null` |
| `signIn(returnTo?)`                               | navigates to `/api/customer/auth/login?returnTo=…` (default: the current path + query; always `utils.safeReturnTo`) |
| `signOut({ navigate? })`                          | `POST /api/customer/auth/logout`, then follows its `redirectTo` unless `navigate: false` |
| `otp.request(uid, identifier)`                    | `{ resendAfterSec }`, or `{ redirectTo }` when the interaction already ended     |
| `otp.verify(uid, identifier, code, name?)`        | `{ redirectTo }`                                                               |
| `password.signIn(uid, identifier, password)`      | `{ redirectTo }`                                                               |
| `passwordReset.request(identifier)` / `.confirm(identifier, code, newPassword)` | password reset by code                         |
| `followRedirect({ redirectTo })`                  | navigates there when it is a path or on this origin, otherwise to `/`          |

The interaction calls (`uid` from the sign-in page's `?uid=`) are what a login page needs; see
`examples/my-store/app/(site)/account/login/login-forms.tsx`.

## Account (`client.account`)

`update({ name })`, `password.set(newPassword)` (no password yet), `password.change(currentPassword, newPassword)`,
`identifiers.add(identifier)` (sends a code), `identifiers.verify(identifier, code)` (→ the updated `Customer`),
`identifiers.remove(id)`.

## React (client components)

```tsx
'use client';
import { useClient, useCustomer, useSignIn, useSignOut } from '@opencloudcms/client';

export function AccountMenu() {
  const { customer, loading, refresh } = useCustomer(); // one me() per provider mount, shared
  const signIn = useSignIn();                            // (returnTo?) => void; default returnTo: this page
  const signOut = useSignOut();                          // () => Promise<void>: logout, refresh, follow redirectTo
  if (loading) return <span className="h-9 w-24" />;
  return customer ? <button onClick={signOut}>{customer.name}</button> : <button onClick={() => signIn()}>Sign in</button>;
}
```

`useClient()` gives the provider's client (`.request`, `.auth`, `.account`, `.content`). Call `refresh()` after
changing the customer (name, identifiers).

## Next server helpers (server components, route handlers)

- `getCustomer()` → `Customer | null` for the current request (forwards its cookie; never cached).
- `requireCustomer({ returnTo? })` → `Customer`, or `redirect()` to `/api/customer/auth/login?returnTo=…`
  (`returnTo` defaults to the `x-pathname` header, then `next-url`, then `/`).
- `serverClient(opts?)` — loopback client (`http://127.0.0.1:${PORT ?? 4000}`) that forwards the request's `cookie`
  header (only to the loopback origin); requests default to `cache: 'no-store'`. Makes the page dynamic.
- `publicClient(opts?)` — loopback client without cookies, so pages stay static/cacheable (`next: { revalidate, tags }`
  pass through).
- `loopbackUrl()` — the loopback base URL, read per call.

```tsx
// app/(site)/orders/page.tsx
import { requireCustomer, serverClient } from '@opencloudcms/client';

export default async function Orders() {
  await requireCustomer({ returnTo: '/orders' });
  const { data } = await serverClient().request<{ data: Order[] }>('GET', '/api/store/orders');
  return <OrderList orders={data} />;
}
```

## Utilities (`utils`)

Only through the `utils` object:

- `utils.formatMoney({ amount, currency }, locale)`, `utils.formatDate(value, locale, 'date' | 'datetime')`.
- `utils.normalizeIdentifier(raw, region)` → `{ kind: 'email' | 'phone', value }` or `null` (same rules as the
  server: email lower-cased, phone to E.164; for form validation, the server stays authoritative).
- `utils.safeReturnTo(path)` — a local path (starts with `/`, no `//`, no `\`, no control characters), else `/`.
- `utils.buildQuery(params)` — a query string as the content API reads it (`filter[field]=v`, arrays joined by `,`).
