# Storefront SDK (`@opencloudcms/client`) and Page Actions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One storefront SDK imported from `@opencloudcms/client` (API calls, cookies/session, current customer, auth,
account, actions, React and Next helpers, utilities, typed content via codegen), then page actions on top of it:
coders define actions and handle their events in code; admins attach an action to a button or form and fill params.

**Architecture:** Part A adds `packages/client` (no server deps; ESM + CJS + `react-server` build behind one import
path), moves `core/blocks` fetching and my-store onto it, and has codegen emit a typed `cms` client. Part B adds the
server half of actions in `@opencloudcms/core` (`defineAction`, one endpoint, manifest), the client half in the SDK
(`ActionRunner`, `defineActionClient`, `useAction`), the `run` button action and `Form` element in the block runtime
and builder, and page Access + `definePageHooks`.

**Tech Stack:** TypeScript, React 19 / Next App Router (RSC), NestJS, zod, vitest (+ jsdom and @testing-library/react
as dev deps of `packages/client` only), pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-01-storefront-client-sdk-design.md` (Part A) and
`docs/superpowers/specs/2026-11-30-page-actions-design.md` (Part B, revised 2026-12-01). Both are binding; read the
sections your task names.

## Global Constraints

- Storefront only: the admin SPA keeps `admin/src/lib/api.ts`; it must not import `@opencloudcms/client` (the admin *builder* may fetch the action manifest with its own api client).
- Single import path `@opencloudcms/client`; `package.json` `exports["."]` = `{ types, "react-server": <server build>, import: <esm build>, require: <cjs build> }`; per-file `'use client'` directives preserved (no single-file bundle).
- `packages/client` depends on no Nest/Kysely/`@opencloudcms/core`/`@opencloudcms/oauth2`; `react`, `next` are optional peerDependencies; `libphonenumber-js` is a dependency.
- Cookie mode never exposes tokens; bearer mode only adds `Authorization: Bearer <getAccessToken()>`.
- Utilities are exported only as one namespace object `utils` (`utils.formatMoney`, `utils.formatDate`, `utils.normalizeIdentifier`, `utils.safeReturnTo`, `utils.buildQuery`), not as top-level names.
- `utils.safeReturnTo`: starts with `/`, no `//`, no `\`, no control characters; else `/` (same rule as oauth2 `sanitizeCustomerReturnTo`).
- Error shape from the API: `{ error: { code, message, issues? } }`; fallback code `http_<status>`; network failure code `network_error`.
- Built-in error messages in `en-US` and `vi-VN` for: `invalid_identifier`, `identifier_kind_disabled`, `method_disabled`, `invalid_code`, `invalid_credentials`, `account_disabled`, `rate_limited`, `weak_password`, `validation_failed`, `unauthenticated`, `login_expired`, `invalid_state`, `unknown_action`, `action_failed`, `network_error`.
- Loopback base URL rule: `http://127.0.0.1:${PORT ?? 4000}`, read per call (exactly `core/blocks/src/next/shared.ts`; `OPENCLOUDCMS_INTERNAL_URL` was removed and must not return).
- Content list query encoding exactly as `parseListQuery` accepts: `filter[field]=v`, `filter[field][in]=a,b`, `sort`, `limit`, `offset`, `locale`, `fallback`; `byIds` chunks of 100.
- Actions: `POST /api/actions/:name` body `{ id: <uuid>, params, input, page?: { documentId, locale } }` → `200 { ok: true, result }`; `GET /api/actions/manifest` (public, `Cache-Control: public, max-age=60`); errors `404 unknown_action`, `401 unauthenticated` (+ `signIn` path), `422 validation_failed` with `issues` paths `['input', <field>]` / `['params', <name>]`, `500 action_failed` (message not leaked); result ≤ 64 KB.
- Built-in action names `sign-in`, `sign-out`, `navigate-back` are reserved.
- Existing `overlay` / `scroll` button actions render and behave unchanged; existing `core/blocks` exports (`publicFetcher`, `adminFetcher`, `FetchError`, `createCmsPage`) keep working.
- DOM event name `opencloudcms:action`, `detail: { name, phase, ok?, code? }`, phases `trigger | pending | success | error | settled`, bubbling, dispatched on the trigger element.
- Page field `access`: `'public' | 'customer'`, shared (not localizable), default `'public'`; base page with `customer` → `422 base_page_access`.
- `@/` aliases only in Next-compiled files (`app/**`, `src/actions/*.client.ts`, `src/actions/client.ts`); those browser files are excluded from `tsconfig.server.json`.

## Review Focus

1. **Double click / double submit on an order button** — exactly one `POST /api/actions/:name` and one order (Task 11 test `second trigger while pending is ignored`; Task 15 test `same req.id twice creates one order`).
2. **Tampered params** (browser edits `productId`, adds `price`/`customerId`) — server validates params as untrusted, ignores unknown keys, re-reads prices (Task 9 test `unknown params keys → 422`; Task 15 test `price in params is ignored`).
3. **Session expired between page load and click** — server `401 unauthenticated` → runner navigates to sign-in with `returnTo` = current path, no error toast (Task 11 test `401 from server redirects to sign-in`).
4. **Importing `@opencloudcms/client` in a server component / Nest** — no crash at import; hooks throw only when called; `require` works (Task 1 test `exports resolve per condition`; Task 4 test `server build has no hooks and default build stubs server helpers`).
5. **`returnTo` / `redirectTo` pointing off-site** (`//evil.com`, `https://evil.com`) — SDK navigates to `/` instead (Task 3 test `followRedirect refuses other origins`; Task 3 `safeReturnTo` cases).

---

## File Structure

```
packages/client/                                  NEW package @opencloudcms/client
  package.json  tsconfig.json tsconfig.esm.json tsconfig.cjs.json  vitest via root config
  src/index.ts            default entry (everything; server helpers are stubs)
  src/server.ts           react-server entry (no hooks; real server helpers; Provider re-exported from react/provider.tsx)
  src/core/client.ts      createClient, Client, request
  src/core/errors.ts      ApiError, isApiError, errorMessage, messages (en-US, vi-VN)
  src/core/content.ts     content + assets + createContentApi
  src/core/auth.ts        auth (me, methods, signIn, signOut, otp, password, passwordReset, followRedirect)
  src/core/account.ts     account
  src/core/actions.ts     actions.run / manifest (transport only)
  src/core/utils.ts       `utils` namespace: formatMoney, formatDate, normalizeIdentifier, safeReturnTo, buildQuery
  src/core/types.ts       Customer, Identifier, SignInMethods, Money, EntryMeta, ListResult, ActionManifest…
  src/next/server.ts      serverClient, publicClient, getCustomer, requireCustomer, loopbackUrl
  src/next/stubs.ts       throwing stubs for the default build
  src/react/provider.tsx  'use client': OpenCloudCmsProvider, useClient, useCustomer, useSignIn, useSignOut, useAction
  src/react/stubs.ts      hook stubs for the server build
  src/actions/runner.ts   ActionRunner, defineActionClient, ui, built-ins (Part B)
packages/core/blocks/src/fetchers.ts, next/shared.ts, next/page.tsx    move onto the SDK
packages/codegen/src/codegen.ts                     emit src/generated/client.ts
packages/cli/src/init/templates.ts                  aliases, providers.tsx, tsconfig.server excludes
packages/oauth2/src/customers/customer-auth.controller.ts   /me identifier ids
packages/schema/src/actions.ts, composed-block.ts   run action, Form element, Button submit
packages/core/src/actions/*                          defineAction, p.*, ActionError, registry, controller (Part B)
packages/core/src/pages/*                            access field, by-path gate
packages/core/blocks/src/client/ActionButton.tsx, client/Form.tsx, composed/render.tsx   runtime
packages/core/admin/src/block-builder/ActionField.tsx + page settings     builder
examples/my-store/…                                  migration to SDK (Task 8), actions demo (Task 15)
```

---

## Part A — Storefront SDK

### Task 1: Package scaffold, core client, errors, dual build

**Files:** Create `packages/client/{package.json,tsconfig*.json,README.md}`, `src/index.ts`, `src/server.ts`, `src/core/{client,errors,types}.ts` · Modify root `package.json` build order if needed, `vitest.config.ts` (include `packages/client/test/**`) · Test `packages/client/test/client.test.ts`, `packages/client/test/exports.test.ts`

**Interfaces — Produces:**
- `interface ClientOptions { baseUrl?: string; auth?: 'cookie' | 'bearer'; getAccessToken?: () => string | null | Promise<string | null>; locale?: string; fetch?: typeof fetch; headers?: Record<string, string>; messages?: Partial<Record<string, Partial<Record<'en-US' | 'vi-VN', string>>>> }`
- `createClient(o?: ClientOptions): Client`; `Client.request<T>(method: 'GET'|'POST'|'PATCH'|'PUT'|'DELETE', path: string, o?: { body?: unknown; query?: Record<string, unknown>; headers?: Record<string, string>; signal?: AbortSignal; cache?: RequestCache; next?: { revalidate?: number | false; tags?: string[] } }): Promise<T>`; `Client.options` (readonly resolved options)
- `class ApiError extends Error { status: number; code: string; issues?: { path: (string|number)[]; message: string }[] }`, `isApiError(e): e is ApiError`, `errorMessage(err: unknown | string, locale?: string, extra?: ClientOptions['messages']): string`
- credentials: cookie mode `'same-origin'` when `baseUrl` is `''` or same origin as `location`, `'include'` otherwise; 204/empty body → `undefined`.
- [ ] **Step 1: Failing tests** — `request` sends JSON body + content-type, `locale` query and `Accept-Language`; bearer mode adds `Authorization` only when the token is non-null; `{error:{code:'rate_limited',message:'x'}}` 429 → `ApiError{status:429, code:'rate_limited'}`; HTML 502 → `code:'http_502'`; fetch rejects → `code:'network_error'`; `errorMessage('invalid_code','vi-VN')` is the vi text, unknown code → generic text, `messages` override wins. `exports.test.ts`: after `pnpm --filter @opencloudcms/client build`, `require('@opencloudcms/client')` works, `import()` with conditions `['react-server']` resolves `dist/…/server.js` (use `import.meta.resolve`-style check or read package.json exports + file existence), and the built `server.js` file retains a `'use client'` re-export file (`react/provider.js` starts with `'use client'`).
- [ ] **Step 2: Run** `pnpm vitest run packages/client` — FAIL.
- [ ] **Step 3: Implement** (tsc twice: ESM to `dist/esm`, CJS to `dist/cjs`; `src/server.ts` and `src/index.ts` as entries; Provider file added in Task 5 — for now export `createClient`, errors, types).
- [ ] **Step 4: Run** — PASS; `pnpm -r --filter './packages/*' build` succeeds with client built before core.
- [ ] **Step 5: Commit** `feat(client): storefront SDK package with core client and errors`

### Task 2: Content, assets and typed content API

**Files:** Create `packages/client/src/core/content.ts` · Test `packages/client/test/content.test.ts`

**Interfaces — Produces:** `client.content.list<T>(apiId, o?: { filter?: Record<string, string | number | boolean | { in: (string|number)[] }>; sort?: string; limit?: number; offset?: number; locale?: string; fallback?: string }): Promise<ListResult<T>>` (`ListResult<T> = { data: T[]; meta: <API meta as returned> }`), `get<T>(apiId, documentId, o?)` → `T | null` on 404, `bySlug<T>(apiId, slug, o?)` → `T | null`, `byIds<T>(apiId, ids, o?)` → `T[]` (chunks of 100, order of `ids` preserved, missing omitted); `client.assets.url(id, o?: { width?: number; format?: 'webp' | 'avif' | 'jpeg' | 'png' })` (same URL rules as `core/blocks` today — read `fetchers.ts`/`media.ts` and reuse); `createContentApi<M extends Record<string, unknown>>(): ContentApi<M>` where `ContentApi<M> = { [K in keyof M]: TypedContent<M[K]> } & { with(client: Client): ContentApi<M> }`; default client = `defaultClient()` (Task 4 makes it `publicClient()` on the server build, a same-origin cookie client in the browser; in this task export `setDefaultClientFactory(fn)` used by the entries).
- [ ] **Step 1: Failing tests** — `list('product', { filter: { brand: 'b1', documentId: { in: ['a','b'] } }, sort: 'name', limit: 5 })` hits `/api/content/product?filter[brand]=b1&filter[documentId][in]=a,b&sort=name&limit=5`; `get` 404 → `null`; `bySlug` returns first or `null`; `byIds` with 150 ids makes 2 calls and keeps order; typed `createContentApi<{ product: { slug: string | null } }>().product.list({ filter: { slug: 'x' } })` compiles and `filter: { nope: 1 }` is a type error (`// @ts-expect-error`).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(client): content, assets and typed content API`

### Task 3: Customer auth, account, utilities (+ `/me` identifier ids)

**Files:** Create `packages/client/src/core/{auth,account,utils}.ts` · Modify `packages/oauth2/src/customers/customer-auth.controller.ts` (`me` identifiers include `id`) and its test · Test `packages/client/test/auth.test.ts`, `utils.test.ts`

**Interfaces — Produces:**
- `Customer = { id: string; name: string | null; identifiers: { id: string; kind: 'email' | 'phone'; value: string; verified: boolean }[] }`; `SignInMethods = { email: { otp: boolean; password: boolean } | null; phone: … | null }`
- `client.auth.me(): Promise<Customer | null>` (401 → null); `methods()`; `signIn(returnTo?: string): void` (cookie mode: `location.assign('/api/customer/auth/login?returnTo=' + safeReturnTo(returnTo ?? current path))`; bearer → throws `ApiError` code `unsupported_in_bearer_mode`); `signOut(o?: { navigate?: boolean }): Promise<{ redirectTo: string }>`; `otp.request(uid, identifier)` → `{ resendAfterSec }`; `otp.verify(uid, identifier, code, name?)` → `{ redirectTo }`; `password.signIn(uid, identifier, password)` → `{ redirectTo }`; `passwordReset.request(identifier)`; `passwordReset.confirm(identifier, code, newPassword)`; `followRedirect(r: { redirectTo: string }): void` (same-origin absolute or path only; else `/`)
- `client.account.update({ name })`, `password.set(newPassword)`, `password.change(currentPassword, newPassword)`, `identifiers.add(identifier)`, `identifiers.verify(identifier, code)`, `identifiers.remove(id)` — paths/bodies exactly as `packages/oauth2/src/customers/account.controller.ts`
- `export const utils = { formatMoney(m: Money, locale: string): string /* Intl currency */, formatDate(v: string | Date, locale: string, style?: 'date' | 'datetime'): string, normalizeIdentifier(raw, region) /* same algorithm as packages/oauth2/src/customers/identifier.ts — copy with a test of the same cases */, safeReturnTo(path?: string): string, buildQuery(params): string }` — internal SDK code imports the functions directly from `core/utils.ts`; the public entry exports only `utils`
- [ ] **Step 1: Failing tests** — each method's method/path/body against a fake fetch; `me()` 401 → null; `followRedirect refuses other origins` (`https://evil.com/x`, `//evil.com` → `/`; `/account` kept); `utils.safeReturnTo` cases `//a`, `/\a`, `/a\tb`, `x` → `/`; `utils.normalizeIdentifier` same cases as the oauth2 unit test; `import * as m from '../src/index'` has `m.utils.formatMoney` and no top-level `m.formatMoney`; oauth2: `GET /api/customer/auth/me` identifiers carry `id`.
- [ ] **Step 2–4:** FAIL → implement → PASS (`pnpm vitest run packages/client packages/oauth2/test/integration/customer-bff.test.ts`).
- [ ] **Step 5: Commit** `feat(client): customer auth, account and utilities`

### Task 4: Next server helpers and build-specific entries

**Files:** Create `packages/client/src/next/{server,stubs}.ts`, `src/react/stubs.ts` · Modify `src/index.ts`, `src/server.ts`; move the loopback URL helper from `packages/core/blocks/src/next/shared.ts` into the SDK (`loopbackUrl()`) and make `shared.ts` re-export/use it · Test `packages/client/test/server.test.ts`

**Interfaces — Produces:** `loopbackUrl(): string`; `publicClient(o?: Omit<ClientOptions,'baseUrl'|'auth'>): Client` (loopback, no cookie forwarding); `serverClient(o?)` → loopback client forwarding the incoming `cookie` header, read via `await import('next/headers')` inside the function; `getCustomer(): Promise<Customer | null>`; `requireCustomer(o?: { returnTo?: string }): Promise<Customer>` (signed out → `redirect('/api/customer/auth/login?returnTo=' + safeReturnTo(returnTo))` via lazy `next/navigation`); default build: these four names (and `publicClient`) are stubs throwing `Error('<name> is only available in a server component')`; server build: hooks (`useCustomer`, `useClient`, `useSignIn`, `useSignOut`, `useAction`) are stubs throwing `Error('<name> is not available in a server component')`; default content client: server build → `publicClient()`, default build → same-origin cookie client.
- [ ] **Step 1: Failing tests** — `server build has no hooks and default build stubs server helpers` (import `src/server.ts` and `src/index.ts` directly; calling a hook from server throws the message; calling `getCustomer` from index throws); `serverClient` forwards `cookie` from a mocked `next/headers` (`vi.mock('next/headers')`); `requireCustomer` calls mocked `redirect` with the encoded safe `returnTo` when `me` is 401; `publicClient` sends no cookie and passes `next: { revalidate: 60 }` through to fetch; `loopbackUrl` honours `OPENCLOUDCMS_INTERNAL_URL` then `PORT`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(client): Next server helpers and per-condition entries`

### Task 5: React provider and hooks

**Files:** Create `packages/client/src/react/provider.tsx` (`'use client'`) · Modify `src/index.ts` (export all), `src/server.ts` (re-export `OpenCloudCmsProvider` only from `./react/provider`) · Add devDeps `@testing-library/react`, `jsdom` to `packages/client` · Test `packages/client/test/react.test.tsx` (`// @vitest-environment jsdom`)

**Interfaces — Produces:** `<OpenCloudCmsProvider client?: Client; actions?: ActionClientDefinition[]; signInPath?: string; initialCustomer?: Customer | null>` (no `client` → `createClient()`; `signInPath` default `/account/login` stored for the runner); `useClient(): Client`; `useCustomer(): { customer: Customer | null; loading: boolean; refresh(): Promise<void> }` (one `me()` per provider mount shared by all consumers; `initialCustomer` given → no fetch); `useSignIn(): (returnTo?: string) => void`; `useSignOut(): () => Promise<void>` (calls `auth.signOut`, then `refresh()` before navigating). `useAction` is added in Task 11 (export a placeholder only if needed for types — prefer adding it there).
- [ ] **Step 1: Failing tests** — two `useCustomer` consumers → one `me` call; `initialCustomer` → zero calls; `refresh()` refetches; `useSignOut` posts logout then customer becomes null; using a hook outside the provider throws `OpenCloudCmsProvider is missing`.
- [ ] **Step 2–4:** FAIL → implement → PASS; build keeps `'use client'` at the top of `dist/esm/react/provider.js` (assert in `exports.test.ts`).
- [ ] **Step 5: Commit** `feat(client): React provider and customer hooks`

### Task 6: Codegen emits the typed content client

**Files:** Modify `packages/codegen/src/codegen.ts` (new generated file) · Test `packages/codegen/test/codegen-client.test.ts`; regenerate `examples/my-store/src/generated/client.ts`

**Interfaces — Consumes:** `createContentApi` (Task 2). **Produces:** `src/generated/client.ts` with the generated header comment, `import { createContentApi } from '@opencloudcms/client';`, `import type { … } from './types';` and `export const cms = createContentApi<{ <apiId>: <TypeName>; … }>();` for **public** (non-private) types only, sorted by apiId; `src/generated/index.ts` does **not** export it.
- [ ] **Step 1: Failing test** — for definitions `product` (public) and `order` (private): output contains `product: Product` and not `order`; `index.ts` output has no `client` export; `check` reports the file stale when missing.
- [ ] **Step 2–4:** FAIL → implement → PASS; run `pnpm --filter my-store exec opencloudcms generate` (or the repo's generate script) and commit the new file.
- [ ] **Step 5: Commit** `feat(codegen): typed storefront content client`

### Task 7: `core/blocks` fetching on the SDK

**Files:** Modify `packages/core/blocks/src/fetchers.ts`, `src/next/shared.ts`, `src/next/page.tsx`, `packages/core/package.json` (dependency `@opencloudcms/client: workspace:*`) · Test existing `packages/core/test/**` blocks/page tests stay green; add `packages/core/test/blocks/fetchers-sdk.test.ts`

**Interfaces — Consumes:** `createClient`, `ApiError`, `loopbackUrl`, `Client.request` (Tasks 1, 4). **Produces:** unchanged exports `publicFetcher(baseUrl)`, `adminFetcher(...)`, `FetchError` (now `FetchError extends ApiError` — keep `name === 'FetchError'` and `status`); `createCmsPage` uses the SDK client for its JSON calls.
- [ ] **Step 1: Failing test** — `publicFetcher` issues the same URLs as before for list/assets/byIds and throws `FetchError` (instanceof `ApiError`) with the API's message on 4xx.
- [ ] **Step 2–4:** FAIL → implement → PASS: `pnpm --filter @opencloudcms/client build && pnpm --filter @opencloudcms/core build && pnpm vitest run packages/core`.
- [ ] **Step 5: Commit** `refactor(blocks): fetch through @opencloudcms/client`

### Task 8: my-store and `init` templates on the SDK (imports cleanup)

**Files:** Modify `examples/my-store/{tsconfig.json,tsconfig.server.json,package.json}`, `app/(site)/layout.tsx`, `app/(site)/account/**`, `app/(site)/[[...path]]/page.tsx`, `app/(admin)/**` deep imports; create `examples/my-store/app/providers.tsx` (`'use client'`, renders `<OpenCloudCmsProvider signInPath="/account/login">`); delete `examples/my-store/app/(site)/account/client.ts` · Modify `packages/cli/src/init/templates.ts` (tsconfig `paths: { "@/*": ["./src/*"] }`, `providers.tsx`, layout uses it, `tsconfig.server.json` excludes `src/actions/*.client.ts` and `src/actions/client.ts`) · Docs: `packages/client/README.md` (all APIs above, server/client usage table, bearer mode), root README "Storefront code" section, CHANGELOG
- **Header sign-in entry (user request):** a code block `src/blocks/header-account/header-account.block.tsx`
  (`defineBlock`, label `Header account` / `Tài khoản (đầu trang)`) rendering a `'use client'` `AccountMenu`:
  signed out → button "Đăng nhập" calling `useSignIn()(location.pathname + location.search)` (so the shopper comes
  back to the page they were on); signed in → the customer's name (or phone/email) linking to `/account` + button
  "Đăng xuất" (`useSignOut()`); while `useCustomer().loading` → a same-size placeholder (no layout shift). Placed at
  the right of the store header on every page, desktop and mobile: add a `Slot` named `account` to the `StoreHeader`
  composed tree and put `HeaderAccount` into it in the example's seed/page data (follow how existing seeds place
  blocks). `/account/login` opened **without** `uid` redirects to `/api/customer/auth/login?returnTo=` +
  `utils.safeReturnTo(searchParams.returnTo ?? '/')` instead of showing an error.
- [ ] **Step 1: Failing test** — `packages/cli/test/init-templates.test.ts` (extend existing): generated tsconfig has the `@/*` path, `app/providers.tsx` is emitted with `'use client'` and `OpenCloudCmsProvider`, `tsconfig.server.json` excludes the client action files.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; my-store pages and the `HeaderAccount` block use `useCustomer`, `useSignIn`, `useSignOut`, `useClient().auth/account`, `errorMessage`, `utils.formatMoney`, `cms` where content is read; no file under `examples/my-store/app` imports with `../../` into `src/` (grep check in the report).
- [ ] **Step 4: Run** `pnpm test` and `pnpm typecheck` (incl. my-store) — PASS. Add `packages/client/test/account-menu.test.tsx`-style test in my-store is not possible (Next tsconfig); instead put `AccountMenu`'s logic in a tested hook-free helper if any branching beyond the three states exists. Manual (human): header shows "Đăng nhập" on `/shop/ao`; signing in returns to `/shop/ao` and the header shows the name; "Đăng xuất" returns to `/` signed out.
- [ ] **Step 5: Commit** `refactor(my-store): storefront code on @opencloudcms/client; header sign-in; init templates with aliases`

## Part B — Page actions

### Task 9: Server half — `defineAction`, params, endpoint, manifest

**Files:** Create `packages/core/src/actions/{define.ts,params.ts,action-error.ts,registry.service.ts,actions.controller.ts}` · Modify `packages/core/src/options.ts` (`actions?: ActionDefinition[]`), `opencloudcms.module.ts`, `index.ts` exports · Test `packages/core/test/integration/actions.test.ts`

**Interfaces — Produces:**
- `defineAction<P extends ParamsShape, I extends z.ZodTypeAny | undefined>(name: string, def: { label: LocalizedText; params?: P; input?: I; requireCustomer?: boolean; previewSafe?: boolean; rateLimit?: { perCustomer?: number; perIp?: number; windowSec: number }; run(args: { params: ParamValues<P>; input: I extends z.ZodTypeAny ? z.infer<I> : undefined }, ctx: ActionContext): unknown | Promise<unknown> }): ActionDefinition` — name `^[a-z][a-z0-9-]{1,47}$`, reserved built-ins refused at boot.
- `p.text({ max? })`, `p.number({ min?, max?, default? })`, `p.boolean()`, `p.select(options: string[])`, `p.entryRef(apiId)` (uuid of an entry of that type, verified to exist and be published), `p.overlay()` (OVERLAY_NAME_RE), `p.url()` (path or https URL); all optional unless `{ required: true }`; unknown keys → `422`.
- `ActionContext = { customer: { id: string } | null; locale: string; ip: string; userAgent?: string; db; entries: EntriesService; private: PrivateEntriesService; page: { documentId: string; path: string } | null; requestId: string }` — `entries` / `private` calls pass the customer (or system) actor.
- `class ActionError(code: string, message: string, issues?)` → 422.
- `ActionsRegistry.manifest(): ActionManifest` (`{ actions: { name, label, params: ParamDescriptor[], hasInput, requireCustomer, previewSafe }[] }`); routes per Global Constraints; customer resolved with `CustomerAuthenticator.tryAuthenticate` (a foreign Origin on cookie writes is 403, per Task 10 of the previous plan); rate limit via oauth2 `RateLimiter` keys `action:<name>:cust:<id>` / `action:<name>:ip:<ip>`.
- [ ] **Step 1: Failing tests** — manifest lists a test action without its `run`; `unknown params keys → 422` (`issues` path `['params','evil']`); `requireCustomer` without session → 401 `unauthenticated` with `signIn`; with a customer cookie → `run` gets `ctx.customer.id` and a private entry created through `ctx.private` has `ctx.actor` customer in entry hooks; `ActionError` → 422 with issues; thrown `Error('secret')` → 500 `action_failed` and body lacks `secret`; result > 64 KB → 500; rate limit → 429; `entryRef` of a draft-only entry → 422; reserved name at boot → error; admin `oc_session` alone does not count as a customer.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(core): server actions with manifest and endpoint`

### Task 10: Schema — `run` action, `Form` element, submit buttons

**Files:** Modify `packages/schema/src/actions.ts`, `packages/schema/src/composed-block.ts` · Test `packages/schema/test/actions.test.ts`, `composed-block.test.ts` (extend)

**Interfaces — Produces:** `ButtonAction` adds `{ type: 'run'; name: string; params?: Record<string, string | number | boolean | null> }`; `validateButtonAction(v, path, manifest?)` — shape-only without manifest (name pattern, params flat scalars); with a manifest: unknown action → `unknown_action`, required params missing, param type mismatch; composed element `Form` (container; props `action` (run only, required), `resetOnSuccess` bool default true); `Button` prop `submit: boolean` valid only inside a `Form` and then `href`/`action` forbidden; a `Form` inside a `Form` → issue.
- [ ] **Step 1: Failing tests** — each rule above, plus existing overlay/scroll fixtures still validate unchanged.
- [ ] **Step 2–4:** FAIL → implement → PASS (`pnpm --filter @opencloudcms/schema build` then dependents' tests).
- [ ] **Step 5: Commit** `feat(schema): run action, Form element and submit buttons`

### Task 11: Client half — `ActionRunner`, `defineActionClient`, `useAction`, built-ins

**Files:** Create `packages/client/src/actions/runner.ts`, `src/core/actions.ts` · Modify `src/react/provider.tsx` (`actions` prop, `useAction`), entries · Test `packages/client/test/runner.test.ts`, `react-actions.test.tsx`

**Interfaces — Produces:**
- `client.actions.run(name, { params?, input?, page?, id? })` → `result`; `client.actions.manifest()` (cached 60 s per client)
- `defineActionClient(name, hooks: { beforeRun?(req, ui): ActionRequest | false | void | Promise<…>; onSuccess?(result, ui): void | Promise<void>; onError?(err: ApiError, ui): void | Promise<void> }): ActionClientDefinition`
- `ActionRequest = { id: string; name: string; params: Record<string, unknown>; input?: Record<string, unknown>; page?: { documentId: string; locale: string } }`
- `class ActionRunner { constructor(o: { client: Client; actions: ActionClientDefinition[]; signInPath: string; ui: UiAdapter; getCustomer(): Promise<Customer | null>; onAuthChange(): void }); run(trigger: HTMLElement | null, req: Omit<ActionRequest,'id'> & { form?: HTMLFormElement }): Promise<{ ok: boolean; result?: unknown; error?: ApiError }> }` — lifecycle per page-actions goal 8 (revised): trigger → collect → auth gate (manifest `requireCustomer`, `getCustomer()`; signed out → navigate `signInPath?returnTo=<current path>`) → `beforeRun` → pending (ignore re-trigger on the same element while pending) → POST → `onSuccess`/`onError` or the default (forms: field errors via `setFieldErrors`, error toast `errorMessage`; success: reset form when `resetOnSuccess`, success toast) → settled; DOM events per Global Constraints; a server `401` → sign-in navigation, no toast.
- `ui = { navigate(path), toast(message, tone?), confirm(message): Promise<boolean>, openOverlay(name), closeOverlay(name?), resetForm(), refresh(), setFieldErrors(issues), defaultBehaviour() }` (`UiAdapter` supplies toast/confirm/overlay; default toast/confirm minimal and themeable via CSS classes `ocms-toast`, `ocms-confirm`).
- Built-ins: `sign-in` (client-only → `auth.signIn(current path)`), `sign-out` (`auth.signOut` then `onAuthChange`, navigate `/` unless a client hook handles `onSuccess`), `navigate-back` (`history.back()`).
- `useActionRunner(): ActionRunner` (the provider's runner, used by `core/blocks` triggers).
- `useAction(name): { run(req?: Partial<ActionRequest>): Promise<{ ok; result?; error? }>; pending: boolean; error: ApiError | null; result: unknown }` (same runner, no trigger element).
- [ ] **Step 1: Failing tests** — `second trigger while pending is ignored` (one fetch); `401 from server redirects to sign-in` with `returnTo` = `location.pathname + search`; `beforeRun` returning `false` → no fetch and `settled` event; client `onSuccess` replaces the default (no toast); default on 422 sets field errors for `['input','email']`; events fired in order `trigger, pending, success|error, settled`; `req.id` is a UUID, new for each trigger; `sign-out` built-in posts logout and refreshes customer; `useAction` exposes `pending` true during the call.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(client): action runner, client hooks and useAction`

### Task 12: Block runtime — run buttons and Form

**Files:** Modify `packages/core/blocks/src/client/ActionButton.tsx`, create `packages/core/blocks/src/client/Form.tsx`, modify `packages/core/blocks/src/composed/render.tsx` (render `Form`, submit Buttons), `packages/core/blocks/src/next/page.tsx` (editor: no run; draft preview: run only `previewSafe`) · Test `packages/core/test/blocks/actions-runtime.test.tsx` (jsdom)

**Interfaces — Consumes:** `useActionRunner()` (Task 11). **Produces:** `ActionButton` for `run` calls `runner.run(button, { name, params, page })`; `Form` collects descendants' controls by `name` with typing per page-actions goal 6 (number inputs → number, Checkbox → boolean or its `value`, Switch → boolean, repeated names → array, empty → omitted), runs native validation first, submits through the runner, shows field errors on matching `name`s (`aria-invalid` + message element), renders a `<noscript>` hint; editor mode (`data-ocms-editor`) shows tooltip "Runs <label>" and does nothing; preview mode non-`previewSafe` → toast `Actions are disabled in preview`.
- [ ] **Step 1: Failing tests** — overlay/scroll buttons unchanged (snapshot of rendered markup and click behaviour); `run` button posts with params and page; Form typing cases; field error appears next to `email`; editor click does nothing; preview + non-safe action → no fetch, toast.
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm vitest run packages/core`.
- [ ] **Step 5: Commit** `feat(blocks): run actions on buttons and the Form element`

### Task 13: Builder — choose an action, fill params, add a Form

**Files:** Modify `packages/core/admin/src/block-builder/ActionField.tsx` (new `run` type: action select from `GET /api/actions/manifest` via the admin api client, param fields per kind — `entryRef` uses the existing entry picker and offers "current entry" in detail templates/collection items, reusing the `entryUrl` binding), block-builder palette (Form element, Button `submit` toggle inside Forms), admin i18n (4 locales), publish path in `packages/core/src/pages/*` (validate `run` actions against the manifest → `422 unknown_action` unless `force`) · Test `packages/core/test/admin/action-field.test.ts` (lib-level, like Task 14 of the previous plan), `packages/core/test/integration/pages-actions-publish.test.ts`
- [ ] **Step 1: Failing tests** — manifest-to-field mapping for each param kind; i18n guard test covers new keys; publishing a page using `nope` → 422 `unknown_action`, with `force` → 200; a page using a valid action publishes.
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(admin): pick an action and its params in the builder`

### Task 14: Page lifecycle — Access and `definePageHooks`

**Files:** Modify `packages/core/src/pages/page.type.ts` (field `access` `f.text({ id: 'fld_page_access', maxLength: 16 })` validated to `public|customer`), core migration for the column, `packages/core/src/pages/*` (base page refusal; `by-path` gate), `packages/core/src/content.controllers.ts`/list (never return `customer` pages' content to anonymous callers), `packages/core/blocks/src/next/page.tsx` (`createCmsPage({ pageHooks })`, forward `oc_customer`, redirect), page settings UI in the admin (Access select), create `packages/core/blocks/src/next/page-hooks.ts` (`definePageHooks`) · Test `packages/core/test/integration/page-access.test.ts`, `packages/core/test/blocks/page-hooks.test.ts`

**Interfaces — Produces:** `by-path` for a `customer` page without a valid `oc_customer` session → `200 { access: 'customer' }` with no content, headers `Cache-Control: no-store`, `Vary: Cookie`; with a valid session → whole page; `definePageHooks({ beforeRender(ctx: { path; locale; page; entry?; customer: Customer | null }): void | { redirect: string } | { notFound: true } | Promise<…> })`; `createCmsPage` order: load → Access (`{access:'customer'}` → `redirect('/api/customer/auth/login?returnTo=' + safeReturnTo(path))`) → detail entry → `beforeRender` → render; not in the editor.
- [ ] **Step 1: Failing tests** — anonymous by-path of a customer page → `{ access: 'customer' }` and no `content`/`title` keys; with customer cookie → content; admin cookie only → still gated; base page with `access: 'customer'` → 422 `base_page_access`; list endpoint for pages omits customer pages' content; `beforeRender` returning `{ notFound: true }` → `notFound()` called; `{ redirect }` → `redirect()`; hooks not called in editor mode.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat: page Access and page hooks`

### Task 15: my-store actions demo, e2e and docs

**Files:** Create `examples/my-store/src/actions/{index.ts,place-order.action.ts,contact-submit.action.ts,place-order.client.ts,client.ts}`, content type `contact-message` (private) + migration, product detail "Mua ngay" button (`place-order`, `productId` bound to current entry), contact Form block, `/account` page Access `customer` (seed/page JSON as the example does), `pageHooks` (404 for `active: false` products) wired in `app/(site)/[[...path]]/page.tsx`, `app/providers.tsx` passes `clientActions` · Docs: core README (actions, params, ActionError, Form, Access, page hooks), client README (runner, `defineActionClient`, `useAction`, events), CHANGELOG · Test `packages/core/test/integration/actions-e2e.test.ts` (test-only actions mirroring the example, no my-store import)
- [ ] **Step 1: Failing e2e** — `same req.id twice creates one order` (action stores `ctx.requestId` and returns the existing order on repeat); `price in params is ignored` (unknown param → 422; total from published product); signed-out run → 401 with `signIn`; signed-in run creates a private order owned by the customer; contact action with bad email → 422 issue on `['input','email']`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** example + docs.
- [ ] **Step 4: Run** `pnpm test` and `pnpm typecheck` — PASS. Manual (human): `pnpm dev`, product page → Mua ngay (signed out → login → back → confirm → order page), contact form errors/success.
- [ ] **Step 5: Commit** `feat(my-store): page actions demo; docs`
