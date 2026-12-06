# Storefront client SDK (`@opencloudcms/client`) — design

Date: 2026-12-01 · Status: draft · Branch: `feat/customer-auth-hooks` (builds on
`2026-11-30-customer-auth-hooks-design.md`; `2026-11-30-page-actions-design.md` builds on this)

## Intent

Storefront code that calls the backend is scattered and ad hoc: `examples/my-store/app/(site)/account/client.ts`
hand-rolls `fetch`, error parsing, error messages and `signIn()`; `packages/core/blocks/src/fetchers.ts` has its own
content fetcher and `FetchError`; pages import with deep relative paths (`'../../../src/blocks'`). Every new project
would copy and re-invent this.

The user wants **one storefront SDK** that projects import from **a single path, `@opencloudcms/client`**: it calls
the backend, handles cookies / session / the current customer, exposes customer auth and account calls, runs page
actions on the client, and ships the small utilities storefronts need. Codegen emits a **typed content client** from
the project's schema on top of it. The admin SPA is out of scope (it is not customizable by projects and keeps its
own `admin/src/lib/api.ts`).

Test target: my-store's site and account pages, the block runtime and the generated client use only
`@opencloudcms/client` (plus `@/…` aliases); `account/client.ts` is gone; a server component reads the customer with
`getCustomer()`, a client component with `useCustomer()`; `cms.product.bySlug('x')` is typed `Product | null`.

## Goals

1. **New package `packages/client` → `@opencloudcms/client`**, no dependency on Nest, Kysely or `@opencloudcms/core`
   (only `@opencloudcms/schema` types if needed, `libphonenumber-js`); `react` and `next` are optional peer deps.
   **One import path.** `package.json` `exports["."]` uses conditions: `react-server` → server build (no React
   context/hooks; includes `getCustomer`, `requireCustomer`, `serverClient`), `default` → full build (everything,
   hooks included), plus a `require` (CommonJS) build for Nest, which loads `@opencloudcms/core/blocks` through
   `require`. One copy per runtime: the browser must never get both the ESM and CJS builds (one React context).
   *(review calls)* The `react-server` build re-exports `OpenCloudCmsProvider` and hook stubs from a file marked
   `'use client'` (the build keeps per-file `'use client'` directives, no single-file bundle), so a server layout can
   render the Provider. In the `default` build `serverClient` / `getCustomer` / `requireCustomer` are stubs that throw
   `"… is only available in a server component"`, so `next/headers` / `next/navigation` never enter the browser
   bundle; calling a hook from a server component throws a clear error at call time, not at import time.
2. **Core client** — `createClient(options): Client`:
   ```ts
   createClient({
     baseUrl?: string,                 // default '' (same origin); required outside a browser unless serverClient()
     auth?: 'cookie' | 'bearer',       // default 'cookie'
     getAccessToken?: () => string | null | Promise<string | null>, // bearer mode
     locale?: string,                  // sent as `locale` query on content calls and Accept-Language
     fetch?: typeof fetch,             // injectable (tests, React Native)
     headers?: Record<string, string>, // extra headers (server forwarding)
     messages?: Partial<ErrorMessages>,// override/extend error messages
   })
   ```
   - `client.request<T>(method, path, { body?, query?, headers?, signal? }): Promise<T>` — JSON in/out; cookie mode
     sends `credentials: 'same-origin'` for the page origin (`'omit'`, never `'include'`, when `baseUrl` is another
     origin — cross-origin storefronts use bearer mode), bearer mode adds
     `Authorization` when a token exists; non-2xx → throws `ApiError`.
   - `class ApiError extends Error { status; code; message; issues? }` built from `{ error: { code, message, issues } }`
     (fallback `code: 'http_<status>'`); `isApiError(e)`.
   - `errorMessage(err | code, locale?)` — built-in messages (en-US, vi-VN) for the standard codes of the customer-auth
     design (`invalid_identifier`, `identifier_kind_disabled`, `method_disabled`, `invalid_code`,
     `invalid_credentials`, `account_disabled`, `rate_limited`, `weak_password`, `validation_failed`,
     `unauthenticated`, `login_expired`, `invalid_state`, `unknown_action`, `action_failed`, network error), merged
     with `options.messages`.
3. **Content** — `client.content`: `list(apiId, { filter?, sort?, limit?, offset?, locale?, fallback? })` →
   `{ data, meta }` (query encoded as `filter[field]=v`, `filter[field][in]=a,b` exactly as `parseListQuery`
   accepts), `get(apiId, documentId, { locale? })` → entry or `null` on 404, `bySlug(apiId, slug, opts)` (list with
   `filter[slug]`, first or `null`), `byIds(apiId, ids)` (chunks of 100). `client.assets.byIds(ids)` → `{ id, url, alt?, width?, height? }[]` (public
   `GET /api/content/assets?ids=`, chunks of 100; the server gives each asset's URL — there is no URL transform route). `core/blocks` fetchers are reimplemented on this
   (their exported names stay for compatibility).
4. **Customer auth** — `client.auth`: `me()` (→ `Customer | null`, 401 → null; *(review call)* `GET
   /api/customer/auth/me` adds each identifier's `id`, so `Customer` has one shape and `identifiers.remove(id)` works), `methods()`, `signIn(returnTo?)`
   (cookie mode: `location.assign('/api/customer/auth/login?returnTo=…')` with `safeReturnTo`), `signOut()` (POST
   logout, then navigate to the returned `redirectTo` unless `{ navigate: false }`), and the interaction steps used
   by a login page: `otp.request(uid, identifier)`, `otp.verify(uid, identifier, code, name?)`,
   `password.signIn(uid, identifier, password)` (each returns `{ redirectTo }`; `followRedirect(r)` navigates
   same-origin only), `passwordReset.request(identifier)`, `passwordReset.confirm(identifier, code, newPassword)`.
   Bearer mode: `me()`/`signOut()` use the bearer; `signIn()` throws `ApiError('unsupported_in_bearer_mode')` (PKCE
   is a non-goal; the app supplies tokens).
5. **Account** — `client.account`: `update({ name })`, `password.set(newPassword)`,
   `password.change(currentPassword, newPassword)`, `identifiers.add(identifier)`,
   `identifiers.verify(identifier, code)`, `identifiers.remove(id)`.
6. **Actions (client half of page actions)** — `client.actions.run(name, { params?, input?, page? })` → `result`
   (POST `/api/actions/:name` with `{ id: <uuid>, params, input, page }`; `id` is the idempotency key),
   `client.actions.manifest()` (cached per client for 60 s). `defineActionClient(name, hooks)` and `ActionRunner`
   (the lifecycle) live here; their behaviour is specified in the page-actions design, which this SDK implements on
   the client side.
7. **React** (default build only): `<OpenCloudCmsProvider client? actions? signInPath? initialCustomer?>` (creates a
   cookie client when none given), `useClient()`, `useCustomer()` → `{ customer, loading, refresh }` (one `me()` per
   provider mount, shared; `refresh()` after sign-in/out actions), `useSignIn()` → `(returnTo?) => void`,
   `useSignOut()` → `() => Promise<void>`, `useAction(name)` → `{ run(req?), pending, error, result }` (goes through
   `ActionRunner`, so client hooks of that action apply).
8. **Next server helpers** (both builds; for server components and route handlers):
   - `serverClient(opts?)` — a client whose `baseUrl` is the loopback API (`http://127.0.0.1:${PORT ?? 4000}`, the rule `core/blocks` uses today) and which forwards the incoming request's
     `cookie` header. It reads `cookies()`/`headers()` from `next/headers` **lazily inside the function** (dynamic
     import), so the module never imports `next/headers` at load time.
   - `publicClient(opts?)` *(review call)* — loopback `baseUrl`, **no** cookie forwarding, so pages using it stay
     static/cacheable; `request()` passes Next cache options through (`{ cache?, next?: { revalidate?, tags? } }`).
     Content in server components uses `publicClient()`; only customer calls use `serverClient()` (which makes the
     page dynamic).
   - `getCustomer()` → `Customer | null` (`serverClient().auth.me()`; never cached across requests).
   - `requireCustomer({ returnTo })` → `Customer`; when signed out calls `redirect()` to
     `/api/customer/auth/login?returnTo=…`.
9. **Utilities, grouped under `utils`** (`import { utils } from '@opencloudcms/client'`; not exported as top-level
   names): `utils.formatMoney(money, locale)`, 
   `utils.normalizeIdentifier(raw, region)` (same rules and library as the server's, for form validation; the server stays
   authoritative), `utils.safeReturnTo(path)` (same rule as the BFF's `sanitizeCustomerReturnTo`: starts with `/`, no `//`,
   no `\`, no control chars; else `/`), `utils.buildQuery(params)`, `utils.formatDate(value, locale, style?)`. Types: `Customer`, `Identifier`, `SignInMethods`,
   `Money`, `EntryMeta`, `ListResult<T>`, `ApiError`.
10. **Typed content client from codegen**: `opencloudcms generate` also writes `src/generated/client.ts`:
    ```ts
    import { createContentApi } from '@opencloudcms/client';
    import type { Product, Brand, … } from './types';
    export const cms = createContentApi<{ product: Product; brand: Brand; … }>(); // public (non-private) types only
    // usage: cms.product.bySlug('x') → Promise<Product | null>; cms.with(client).product.list({ filter: { brand: id } })
    ```
    *(review call)* `cms` is an object bound to the default client: in a server component (`react-server` build)
    `publicClient()`, in the browser the cookie client (same-origin). `cms.with(client)` binds explicitly (e.g. bearer
    client, `serverClient()`). Filter keys are typed to the entry's field names. Private types are omitted.
    `src/generated/index.ts` keeps its server-only exports; `client.ts` is not re-exported from it (it must be
    browser-safe).
11. **Import hygiene**: my-store and the `opencloudcms init` templates get tsconfig `paths` `@/*` → `./src/*`
    (so `@/blocks`, `@/generated`, `@/locales`, `@/theme`, `@/actions`) and Next resolves them; my-store's app files
    switch to aliases. *(review call)* Aliases are used only in Next-compiled files (`app/**` and browser-side files);
    Nest-compiled `src/**` keeps relative imports (`tsc` does not rewrite `paths`). Browser-only files under `src/`
    (`src/actions/*.client.ts`, the client-actions collection `src/actions/client.ts`) are excluded from
    `tsconfig.server.json`. The site mounts the Provider through a small `'use client'` `app/providers.tsx` that
    imports the client actions (standard Next pattern; no functions passed from a server component). `examples/my-store/app/(site)/account/client.ts` is deleted; the account and login pages use
    the SDK.
12. **Block runtime**: `core/blocks` client components that call the backend (`ActionButton` today, the action runner
    and `Form` after page actions) use the SDK; `core/blocks` adds `@opencloudcms/client` as a dependency.

## Non-goals

- Admin SPA (keeps `admin/src/lib/api.ts`).
- OAuth PKCE sign-in flow in the SDK for other-domain browsers (bearer mode with an app-supplied token is supported).
- Data-fetching cache hooks (`useContent`); Next's own fetch/cache stays the way to fetch in server components.
- Generating typed clients for project-specific Nest routes (`client.request<T>()` is the way).
- Server-side (Nest) code in the SDK.

## Anti-goals

- Tokens reaching the browser in cookie mode.
- An SDK import that breaks a Next server component build (hooks/context evaluated at import time) or pulls server
  code into the browser bundle.
- Open redirects through `signIn(returnTo)` / `followRedirect`.
- Breaking existing projects: `@opencloudcms/core/blocks` public exports (`publicFetcher`, `adminFetcher`,
  `FetchError`, `createCmsPage`, …) keep working.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Standalone package `@opencloudcms/client`, one import path with `react-server`/`default` export conditions; codegen adds a typed layer. | One more package to build/publish; usable by same-app site, other domains and React Native. |
| B | Subpath `@opencloudcms/core/client`. | Least restructuring; other-domain/mobile apps would pull core's server dependencies. |
| C | Codegen copies the whole SDK into each project. | Editable per project; fixes never reach projects. |

The user chose A with a single import path (no `/react`, `/next` subpaths).

## Left to the builder

- Build tooling for the dual build (tsup/tsc with two entry points) and how `exports` conditions are wired
  (`react-server`, `default`, `types`).
- File layout inside `packages/client/src`.
- Exact `meta` shape of `list` results (mirror the API).
- Message texts for vi-VN.
- README for the package; root README section on storefront code; CHANGELOG.
