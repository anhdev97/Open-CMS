# Customer sign-in, multi-client OAuth2, CORS admin and lifecycle hooks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Storefront customers sign in (phone or email, OTP or password) through the embedded OAuth2 server as new
clients isolated from admins; admins configure sign-in methods and CORS; entry hooks gain the missing events; customer
auth hooks exist; my-store places orders for signed-in customers.

**Architecture:** `@opencloudcms/oauth2` gets account realms (`admin` → `auth_users`, `customer` → `auth_customers`)
chosen per OAuth client; customer sign-in finishes oidc-provider interactions; the same-app site uses a second BFF
(`oc_customer`), mobile / other domains use public PKCE clients and bearer tokens. OTP is `OtpService` (issue/verify)
+ pluggable `OtpGenerator` / `OtpSender`. Settings (sign-in methods, CORS origins) live in DB tables with a 30 s
per-instance cache. Core forwards `authHooks` / `otp` options and completes `EntryHooks`.

**Tech Stack:** TypeScript, NestJS, oidc-provider v9, openid-client v6, Kysely + Postgres, zod, vitest,
`libphonenumber-js` (new dependency of `@opencloudcms/oauth2`), React admin (packages/core/admin), Next (my-store).

**Spec:** `docs/superpowers/specs/2026-11-30-customer-auth-hooks-design.md`

## Global Constraints

- `@opencloudcms/oauth2` must not import `@opencloudcms/core`.
- Client ids: `opencloudcms-admin` (unchanged), `opencloudcms-storefront` (confidential, BFF), `opencloudcms-storefront-mobile` (public, PKCE), `opencloudcms-storefront-web` (public, PKCE, redirect URIs from `auth_cors_origins`).
- Cookies: customer session `oc_customer` (httpOnly, `path=/`), customer login state `oc_customer_login` (path `/api/customer/auth`, 600 s). Admin `oc_session` / `oc_login` unchanged.
- Customer API prefix `/api/customer/**` is owned by oauth2; projects use `/api/store/**`.
- OTP defaults: `ttlSec: 300, maxAttempts: 5, resendSec: 60, perIdentifierPerHour: 5, perIpPerHour: 30`; codes 6 digits; stored as HMAC-SHA256 with HKDF key label `otp`.
- Customer TTL defaults: `accessToken: 900, refreshToken: 7776000, sessionIdle: 2592000, sessionAbsolute: 7776000` (config `auth.storefront.ttl`), separate from admin TTLs.
- Phone normalized to E.164 with default region `auth.storefront.phoneRegion` (default `'VN'`); email trimmed + lower-cased.
- Sign-in methods default on first read: `{ email: { enabled: true, otp: true, password: true }, phone: { enabled: true, otp: true, password: true } }`.
- New permissions (append to `PERMISSIONS` in `packages/schema/src/permissions.ts`, order kept): `customers.read`, `customers.manage`, `settings.customer-auth`, `settings.cors`.
- Error codes (exact): `identifier_kind_disabled` 422, `method_disabled` 422, `no_sign_in_method` 422, `otp_sender_missing` 409, `invalid_code` 401, `code_expired` 401, `invalid_credentials` 401, `invalid_identifier` 422, `rate_limited` 429, `unauthenticated` 401, `forbidden` 403, `base_page_access` (not this plan).
- OTP request / password-reset request for an **enabled** kind always answer `202` immediately (known, unknown, disabled identifiers alike; a disabled kind answers `422 identifier_kind_disabled`); sending runs in the background; sender failures are only logged and audited (`customer.otp_failed`).
- Production (`NODE_ENV=production`) with storefront enabled: boot fails if the generator is `FixedOtpGenerator` or an **enabled** kind's channel has no sender or a `ConsoleOtpSender`.
- CORS answers never set `Access-Control-Allow-Credentials`; always `Vary: Origin`. Content scope methods `GET, HEAD, OPTIONS`; customer scope `GET, POST, PATCH, DELETE, OPTIONS`; allowed headers `Authorization, Content-Type`.
- Settings / CORS caches: re-read at most every 30 s per instance, immediately after the instance's own write.
- All auth answers `Cache-Control: no-store`; error JSON `{ error: { code, message, issues? } }`.
- Existing admin login, sessions, `defineHooks` files and their tests keep passing unchanged.

## Review Focus

1. **Shared provider session across realms** — a browser signed in as admin opens the storefront authorize URL: it must land on the customer login page, never get a code for the admin account (Task 8 test `admin provider session does not leak into storefront`).
2. **Same identifier typed differently** — `0912 345 678`, `+84912345678`, `84912345678` and ` A@B.com ` vs `a@b.com` must hit the same customer (Task 3 unit cases; Task 9 test `sign-in with another spelling of the phone finds the same customer`).
3. **Code reuse / race** — the same OTP verified twice concurrently signs in at most once; a new code invalidates the older one (Task 5 tests `concurrent verify consumes once`, `new code invalidates older`).
4. **Disabled customer with a live session or bearer token** — the next request answers `401` and the session row is gone (Task 11 test `disabled customer is signed out on next request`).
5. **Admin turns off the only kind a customer uses** — that customer's OTP and password requests answer `422 identifier_kind_disabled`, `GET /methods` returns `null` for the kind, and the admin was warned with the affected count before saving (Task 6 tests `kind off: request 422 identifier_kind_disabled, methods omits it` and the preview count).

---

## File Structure

```
packages/schema/src/permissions.ts                      modify: 4 permissions
packages/core/src/options.ts                            modify: HookActor, EntryHooks additions, authHooks/otp options
packages/core/src/entries.service.ts                    modify: call new hooks, pass actor
packages/core/src/private-entries.service.ts            modify: `customer` option → actor
packages/core/src/content.controllers.ts                modify: pass admin actor
packages/core/src/opencloudcms.module.ts                modify: forward authHooks / otp to OAuth2Module
packages/core/src/http/content-cors.middleware.ts       modify: merge CorsOriginsService origins
packages/oauth2/src/db/migrations/oauth2_0004_customers.ts   create
packages/oauth2/src/db/types.ts                         modify: new tables
packages/oauth2/src/config/schema.ts                    modify: `storefront` section
packages/oauth2/src/customers/identifier.ts             create: normalizeIdentifier
packages/oauth2/src/customers/customer.service.ts       create
packages/oauth2/src/customers/auth-hooks.ts             create: defineAuthHooks, AuthHookError, AuthHookRunner
packages/oauth2/src/otp/otp.types.ts                    create: OtpGenerator, OtpSender, implementations
packages/oauth2/src/otp/otp.service.ts                  create
packages/oauth2/src/otp/otp-guard.ts                    create: production boot check
packages/oauth2/src/customers/sign-in-settings.service.ts   create
packages/oauth2/src/customers/sign-in-settings.controller.ts create (public methods + admin GET/PUT)
packages/oauth2/src/clients/clients.ts                  create: ClientSpec, buildClients
packages/oauth2/src/provider/provider.factory.ts        modify: per-client behaviour, realms
packages/oauth2/src/interaction/customer-interaction.controller.ts create
packages/oauth2/src/interaction/interaction.controller.ts modify: refuse customer interactions
packages/oauth2/src/bff/session.store.ts                modify: table parameter
packages/oauth2/src/bff/oidc-client.ts                  modify: client id/secret/redirect parameters
packages/oauth2/src/customers/customer-auth.controller.ts create: BFF login/callback/me/logout
packages/oauth2/src/guard/customer-auth.decorator.ts    create: @CustomerAuth, @CurrentCustomer, RequestCustomer
packages/oauth2/src/guard/customer-authenticator.ts     create
packages/oauth2/src/guard/auth.guard.ts                 modify: delegate on @CustomerAuth
packages/oauth2/src/customers/account.controller.ts     create: password, reset, profile, identifiers
packages/oauth2/src/customers/customers-admin.controller.ts create
packages/oauth2/src/cors/cors-origins.service.ts        create
packages/oauth2/src/cors/cors-origins.controller.ts     create
packages/oauth2/src/cors/customer-cors.middleware.ts    create
packages/oauth2/src/oauth2.module.ts                    modify: wiring, options
packages/oauth2/src/index.ts                            modify: exports
packages/oauth2/test/support/customer.ts                create: startCustomerInteraction, customerLogin
packages/core/admin/src/pages/CustomerSignIn.tsx        create
packages/core/admin/src/pages/CorsSettings.tsx          create
packages/core/admin/src/navigation.ts, router/routes.tsx modify
examples/my-store/...                                   Task 15
```

---

### Task 1: Entry hooks — actor, afterCreate, afterUpdate

**Files:**
- Modify: `packages/core/src/options.ts`, `packages/core/src/entries.service.ts`, `packages/core/src/private-entries.service.ts`, `packages/core/src/content.controllers.ts`
- Test: `packages/core/test/integration/entry-hooks.test.ts` (use `test/support/core-app.ts` like `private-types.test.ts`)

**Interfaces:**
- Produces:
  - `type HookActor = { kind: 'admin'; id: string } | { kind: 'customer'; id: string } | { kind: 'system' }`
  - `HookContext.actor: HookActor` (always set)
  - `EntryHooks.afterCreate?(entry: Record<string, unknown>, ctx: HookContext): unknown`
  - `EntryHooks.afterUpdate?(entry: Record<string, unknown>, ctx: HookContext & { documentId: string }): unknown`
  - `EntryWriteOptions.actor?: HookActor`; `publish/unpublish/transition` derive `{ kind: 'admin', id: user.id }` when `user` has an id; `remove(apiId, documentId, opts?: { actor?: HookActor })`
  - `PrivateEntryCallOptions.customer?: { id: string }` (wins over `user`); neither → `{ kind: 'system' }`

- [ ] **Step 1: Write failing tests** — register hooks on a test type and assert:
  - `afterCreate` called once with `entry.documentId` equal to the API response's `data.documentId`, after the row is readable (hook reads it through `ctx.db`);
  - `afterUpdate` receives the updated draft and `ctx.documentId`;
  - admin API create → `ctx.actor` `{ kind: 'admin', id: <admin user id> }`; `PrivateEntriesService.create(..., { customer: { id: 'c1' } })` → `{ kind: 'customer', id: 'c1' }`; no option → `{ kind: 'system' }`;
  - `beforeCreate` throwing → `afterCreate` not called; existing `product.hooks`-style hook without new members still works.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/integration/entry-hooks.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** `ctx(apiId, locale, actor)`; call `afterCreate` after `repo.create` commits, with the entry from `this.get(...)` (`.data`); same for update. Error semantics unchanged (throw propagates).
- [ ] **Step 4: Run** the new test and `pnpm vitest run packages/core` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): hook actor, afterCreate and afterUpdate`

### Task 2: Entry hooks — workflow transitions

**Files:** Modify `packages/core/src/options.ts`, `packages/core/src/entries.service.ts` · Test: add to `entry-hooks.test.ts`

**Interfaces:**
- Produces: `EntryHooks.beforeTransition?(documentId: string, action: 'submit' | 'withdraw' | 'reject', ctx: HookContext): unknown` (throw refuses; runs before `workflow.transition`), `EntryHooks.afterTransition?(documentId, action, ctx)` (after commit).

- [ ] **Step 1: Failing tests** on a `review: true` type: submit → `before` then `after` with `'submit'`; `beforeTransition` throwing → `409`/error and workflow state unchanged; approve does **not** call transition hooks (calls publish hooks).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** in `EntriesService.transition`.
- [ ] **Step 4: Run** — PASS. Update root `README.md` hook section (new members, actor, error semantics).
- [ ] **Step 5: Commit** `feat(core): transition hooks`

### Task 3: Customer tables, config section, identifier normalization

**Files:**
- Create: `packages/oauth2/src/db/migrations/oauth2_0004_customers.ts`, `packages/oauth2/src/customers/identifier.ts`
- Modify: `packages/oauth2/src/db/migrations/index.ts`, `packages/oauth2/src/db/types.ts`, `packages/oauth2/src/config/schema.ts`, `packages/oauth2/package.json` (add `libphonenumber-js`), `packages/schema/src/permissions.ts`
- Test: `packages/oauth2/test/integration/customers-migration.test.ts`, `packages/oauth2/test/unit/identifier.test.ts`, `packages/oauth2/test/unit/config.test.ts` (extend)

**Interfaces:**
- Produces tables (columns exactly as spec "Data"): `auth_customers`, `auth_customer_identifiers` (unique `(kind, value)`), `auth_customer_otps` (`purpose` check in `('login','reset','verify')`), `auth_customer_sessions` (same columns as `auth_sessions` with `customer_id`), `auth_customer_settings` (single row `id = 1`, `methods jsonb`, `updated_at`, `updated_by uuid null`), `auth_cors_origins`, `auth_audit_events.customer_id uuid null`.
- `type IdentifierKind = 'email' | 'phone'`; `normalizeIdentifier(raw: string, region: string): { kind: IdentifierKind; value: string } | null`
- `OAuth2Config.storefront: { enabled: boolean; loginPath: string; phoneRegion: string; mobile?: { redirectUris: string[] }; otp: OtpLimits; ttl: Ttls-like (accessToken, refreshToken, sessionIdle, sessionAbsolute) }` with defaults from Global Constraints; `enabled` default `false`; `loginPath` default `'/account/login'`. `AuthFileConfig.storefront?: DeepPartial<...>`.

- [ ] **Step 1: Failing tests**
  - identifier: `'0912 345 678'`, `'+84912345678'`, `'84912345678'` → `{ kind: 'phone', value: '+84912345678' }`; `' A@B.com '` → `{ kind: 'email', value: 'a@b.com' }`; `'abc'`, `''`, `'123'` → `null`;
  - migration: up creates the tables; inserting two identifiers with the same `(kind, value)` fails; down drops them and the audit column;
  - config: `loadConfig(env, { storefront: { enabled: true } })` gives the defaults above; `mobile.redirectUris` non-URL → ConfigError.
- [ ] **Step 2: Run** `pnpm vitest run packages/oauth2/test/unit/identifier.test.ts packages/oauth2/test/integration/customers-migration.test.ts` — FAIL.
- [ ] **Step 3: Implement.** Email = contains `@` and passes the existing `security/email.ts` check; else phone via `parsePhoneNumberFromString(raw, region)?.isValid()`.
- [ ] **Step 4: Run** — PASS, plus `pnpm vitest run packages/oauth2` (existing migration tests).
- [ ] **Step 5: Commit** `feat(oauth2): customer tables, storefront config, identifier normalization`

### Task 4: CustomerService and auth hooks runner

**Files:**
- Create: `packages/oauth2/src/customers/customer.service.ts`, `packages/oauth2/src/customers/auth-hooks.ts`
- Test: `packages/oauth2/test/integration/customer-service.test.ts`, `packages/oauth2/test/unit/auth-hooks.test.ts`

**Interfaces:**
- Produces:
  - `interface Customer { id: string; name: string | null; status: 'active' | 'disabled'; hasPassword: boolean; identifiers: { id: string; kind: IdentifierKind; value: string; verified: boolean }[] }`
  - `CustomerService`: `findById(id)`, `findByIdentifier(kind, value): Promise<(Customer & { passwordHash: string | null }) | undefined>`, `createWithIdentifier({ kind, value, name? }, verified: boolean, trx?)`, `markVerified(identifierId)`, `addIdentifier(customerId, kind, value)`, `removeIdentifier(customerId, identifierId)` (refuses removing the last verified: `409 last_identifier`), `setPassword(customerId, hash)`, `setStatus(id, status)`, `setName(id, name)`, `touchLogin(id)`, `list({ q?, limit, offset })`.
  - `interface AuthHooks { beforeSignUp?(input: { identifier: { kind; value }; name?: string }, ctx: AuthHookContext): unknown; afterSignUp?(c: Customer, ctx); afterSignIn?(c, ctx & { method: 'otp' | 'password'; clientId: string }); afterSignOut?(c, ctx & { clientId: string }); afterPasswordChange?(c, ctx & { reason: 'set' | 'change' | 'reset' }) }`; `AuthHookContext = { db: Kysely<any>; ip?: string; userAgent?: string }`
  - `defineAuthHooks(h: AuthHooks): AuthHooks`; `class AuthHookError(code: string, message: string)`; `AUTH_HOOKS` token; `AuthHookRunner.beforeSignUp(input, ctx)` (chains returned objects, `AuthHookError` → `AuthError(code, 422)`), `AuthHookRunner.after(name, ...args)` (logs, never throws).
- [ ] **Step 1: Failing tests** — duplicate identifier across customers rejected; `removeIdentifier` of last verified → `last_identifier`; runner: two `beforeSignUp` chain modifications in order; `after` with a throwing hook resolves and logs.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): customer service and auth hooks`

### Task 5: OTP — generator, sender, service, production guard

**Files:**
- Create: `packages/oauth2/src/otp/otp.types.ts`, `packages/oauth2/src/otp/otp.service.ts`, `packages/oauth2/src/otp/otp-guard.ts`
- Test: `packages/oauth2/test/integration/otp.test.ts`, `packages/oauth2/test/unit/otp-guard.test.ts`

**Interfaces:**
- Produces:
  - `interface OtpGenerator { generate(): string }`; `RandomOtpGenerator` (6 digits, `crypto.randomInt`); `FixedOtpGenerator(code: string)`
  - `interface OtpSender { send(m: { channel: 'sms' | 'email'; to: string; code: string; purpose: OtpPurpose; locale?: string }): Promise<void> }`; `ConsoleOtpSender`
  - `type OtpPurpose = 'login' | 'reset' | 'verify'`; `interface OtpOptions { generator?: OtpGenerator; senders?: Partial<Record<'sms' | 'email', OtpSender>> }`; token `OTP_OPTIONS`
  - `OtpService.request({ kind, value, purpose, ip, deliver: boolean }): Promise<{ resendAfterSec: number }>` — rate limits (per identifier per hour, per IP per hour, resend cooldown) → `429 rate_limited`; when `deliver`, stores hash, invalidates older unconsumed codes of the same identifier+purpose, sends in background (`setImmediate`), failure → log + audit `customer.otp_failed`
  - `OtpService.verify({ kind, value, purpose, code }): Promise<void>` — throws `invalid_code` (increments attempts) / `code_expired` (expired or attempts ≥ max); consumes with `update ... where consumed_at is null returning` (single use under concurrency)
  - `assertOtpProductionReady(env, storefrontEnabled, opts: OtpOptions, enabledKinds: IdentifierKind[]): void` throws `ConfigError` naming the problem
- [ ] **Step 1: Failing tests** — with `FixedOtpGenerator('123456')`: request then verify `123456` passes; wrong code → `invalid_code`, 5th wrong → `code_expired`; `concurrent verify consumes once` (two parallel verifies: exactly one resolves); `new code invalidates older`; expired (fake clock / set `expires_at` in the past) → `code_expired`; `deliver: false` creates no row and calls no sender but returns the same shape; sender throwing → request still resolves, audit row `customer.otp_failed`; stored `code_hash` ≠ code.
  - guard: production + `FixedOtpGenerator` → throws; production + enabled `phone` without sms sender → throws mentioning `sms`; disabled kind not checked; non-production → never throws.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): OTP service with pluggable generator and senders`

### Task 6: Sign-in methods settings

**Files:**
- Create: `packages/oauth2/src/customers/sign-in-settings.service.ts`, `packages/oauth2/src/customers/sign-in-settings.controller.ts`
- Test: `packages/oauth2/test/integration/sign-in-settings.test.ts`

**Interfaces:**
- Consumes: `OTP_OPTIONS`, `assertOtpProductionReady` semantics (Task 5).
- Produces:
  - `type SignInMethods = Record<IdentifierKind, { enabled: boolean; otp: boolean; password: boolean }>`
  - `SignInSettingsService.get(): Promise<SignInMethods>` (cached 30 s), `put(methods, actorId, meta): Promise<SignInMethods>`, `assertAllowed(kind, method: 'otp' | 'password'): Promise<void>` (throws `identifier_kind_disabled` / `method_disabled`), `affectedCustomers(methods): Promise<number>` (customers with no usable kind+method left)
  - `GET /api/customer/auth/methods` (public) → `{ email: { otp, password } | null, phone: ... | null }`
  - `GET /api/admin/customer-auth/settings` → `{ methods, affectedIfSaved?: never }`; `POST /api/admin/customer-auth/settings/preview` `{ methods }` → `{ affectedCustomers }`; `PUT /api/admin/customer-auth/settings` `{ methods }`; both admin routes `@RequirePermission('settings.customer-auth')`; audit `customer_auth.settings_update`
- [ ] **Step 1: Failing tests** — defaults on empty table; PUT all off → `422 no_sign_in_method`; production with console sms sender + PUT phone enabled → `409 otp_sender_missing`; `kind off: request 422 identifier_kind_disabled, methods omits it`; preview counts a phone-only customer when phone is turned off; missing permission → 403.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): admin-configured customer sign-in methods`

### Task 7: Clients and realms in the provider

**Files:**
- Create: `packages/oauth2/src/clients/clients.ts`
- Modify: `packages/oauth2/src/provider/provider.factory.ts`, `packages/oauth2/src/provider/provider.service.ts`, `packages/oauth2/src/constants.ts`
- Test: `packages/oauth2/test/integration/provider-clients.test.ts`, existing `provider.test.ts` must pass

**Interfaces:**
- Produces:
  - constants `STOREFRONT_CLIENT_ID = 'opencloudcms-storefront'`, `STOREFRONT_MOBILE_CLIENT_ID = 'opencloudcms-storefront-mobile'`, `STOREFRONT_WEB_CLIENT_ID = 'opencloudcms-storefront-web'`, `CUSTOMER_SCOPES = ['openid','profile','email','phone','offline_access']`
  - `interface ClientSpec { id: string; realm: 'admin' | 'customer'; kind: 'confidential' | 'public'; redirectUris: string[]; postLogoutRedirectUris: string[]; refreshTokens: boolean; loginPath: string; scopes: readonly string[] }`
  - `buildClients(cfg: OAuth2Config, webRedirectUris: string[]): ClientSpec[]` — admin always; storefront three only when `cfg.storefront.enabled` (mobile only with `mobile.redirectUris`); `realmOf(clientId): 'admin' | 'customer' | undefined`
  - `ProviderConfigDeps` gains `clients: ClientSpec[]`, `findCustomer(id)`, `customerTtls()`; `client` dep removed.
  - `ProviderService.syncWebClient(redirectUris: string[]): Promise<void>` — upserts the web client's metadata in `auth_oauth_clients`; it is served through the adapter (not a static client) so changes apply without restart.
- [ ] **Step 1: Failing tests** — authorize with `opencloudcms-storefront` redirects to `/account/login?uid=`; admin client still `/admin/login`; `findAccount` for a customer client with an admin user id → no tokens; `admin provider session does not leak into storefront` (sign in as admin with `loginAs`, then authorize storefront with the same cookie jar → login page, not a code); mobile client: PKCE without secret works and issues a refresh token; access token TTL for a customer client = `storefront.ttl.accessToken`; `syncWebClient(['https://shop.example/cb'])` then authorize with that redirect_uri → interaction (no restart); unknown redirect → error.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** per spec "Clients and realms" (interaction URL from `client.loginPath`, `loadExistingGrant` per realm scopes, `issueRefreshToken`/`expiresWithSession`/`ttl.*` per client). Extend `test/support/interaction.ts` `startInteraction(url, { clientId?, redirectUri?, scope? })`; create `test/support/customer.ts`.
- [ ] **Step 4: Run** all `packages/oauth2` tests — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): multiple clients with account realms`

### Task 8: Customer interaction routes (OTP and password)

**Files:**
- Create: `packages/oauth2/src/interaction/customer-interaction.controller.ts`
- Modify: `packages/oauth2/src/interaction/interaction.controller.ts`, `packages/oauth2/src/interaction/interaction.service.ts`
- Test: `packages/oauth2/test/integration/customer-interaction.test.ts`

**Interfaces:**
- Consumes: `OtpService`, `CustomerService`, `SignInSettingsService.assertAllowed`, `AuthHookRunner`, `normalizeIdentifier`, `realmOf`.
- Produces: `InteractionService.clientIdOf(req, res, uid): Promise<string>`; routes `POST /oauth2/interaction/:uid/customer/otp` `{ identifier }` → `202 { resendAfterSec }`; `POST .../customer/otp/verify` `{ identifier, code, name? }` → `{ redirectTo }`; `POST .../customer/password` `{ identifier, password }` → `{ redirectTo }`. Customer routes on an admin interaction → `404`; admin `:uid/login` on a customer interaction → `404`. Rate-limit keys `customer-login:ip:*`, `customer-login:id:*`. Audit `customer.signup`, `customer.login_succeeded|login_failed`, `customer.otp_sent`.
- [ ] **Step 1: Failing tests** — new phone: otp → `202`, verify `123456` → redirectTo, customer created with verified identifier, `beforeSignUp` can set name, throwing `AuthHookError('blocked', …)` → `422 blocked` and no customer; existing customer: verify marks identifier verified; unknown and disabled identifiers → `202` with identical body; password: verified identifier + right password → redirectTo, unverified identifier → `invalid_credentials`, unknown → `invalid_credentials` (dummy verify called); method off → `method_disabled`; same-origin check (`origin` mismatch → 403); cross-realm 404s both ways.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): customer OTP and password sign-in interactions`

### Task 9: Customer BFF (site in the same app)

**Files:**
- Create: `packages/oauth2/src/customers/customer-auth.controller.ts`
- Modify: `packages/oauth2/src/bff/session.store.ts`, `packages/oauth2/src/bff/oidc-client.ts`, `packages/oauth2/src/oauth2.module.ts`
- Test: `packages/oauth2/test/integration/customer-bff.test.ts`; existing `bff-login.test.ts` must pass

**Interfaces:**
- Produces:
  - `SessionStore` parameterized: `new SessionStore(db, cfg, ttls, { table: 'auth_sessions' | 'auth_customer_sessions', ownerColumn: 'user_id' | 'customer_id' })`; tokens `ADMIN_SESSIONS` (existing class token kept for admin), `CUSTOMER_SESSIONS`
  - `OidcClient` parameterized by `{ clientId, secretLabel, redirectPath, scopes }`; tokens `OidcClient` (admin, unchanged) and `CUSTOMER_OIDC_CLIENT`
  - Routes `GET /api/customer/auth/login?returnTo=` (public; `prompt=login`), `GET /api/customer/auth/callback` (public; sets `oc_customer`; calls `afterSignIn` with `method` read from the interaction result's `amr`, `clientId: 'opencloudcms-storefront'`), `GET /api/customer/auth/me` (customer), `POST /api/customer/auth/logout` (customer; revoke, delete row, end provider sessions of that customer, `afterSignOut`, `{ redirectTo: '/' }`). Callback errors redirect to `<loginPath>?error=<code>`.
- [ ] **Step 1: Failing tests** with `customerLogin(t, '0912345678')` helper (drives login → interaction OTP → callback): `oc_customer` set, `oc_session` not; `GET /api/customer/auth/me` → `{ id, name, identifiers }`; `GET /api/auth/me` with only `oc_customer` → 401; logout clears cookie and `afterSignIn`/`afterSignOut` fired once each; `sign-in with another spelling of the phone finds the same customer`; admin `bff-login` suite unchanged.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): customer BFF session`

### Task 10: Customer guard (cookie and bearer)

**Files:**
- Create: `packages/oauth2/src/guard/customer-auth.decorator.ts`, `packages/oauth2/src/guard/customer-authenticator.ts`
- Modify: `packages/oauth2/src/guard/auth.guard.ts`
- Test: `packages/oauth2/test/integration/customer-guard.test.ts` (test-only controller with `@CustomerAuth()` routes, like `guard.test.ts`)

**Interfaces:**
- Produces: `@CustomerAuth()` (method or class), `@CurrentCustomer()` → `RequestCustomer = { id: string; name: string | null; identifiers: { kind: IdentifierKind; value: string; verified: boolean }[]; via: 'cookie' | 'bearer'; clientId: string }`; `req.customer`; `CustomerAuthenticator.authenticate(req, res): Promise<RequestCustomer>`; `CustomerAuthenticator.tryAuthenticate(req, res): Promise<RequestCustomer | undefined>` (for optional-customer routes, used by page actions later).
- [ ] **Step 1: Failing tests** — matrix: customer cookie → 200; customer bearer (mobile token) → 200; admin `oc_session` on a `@CustomerAuth` route → 401; customer cookie/bearer on an admin route (no decorator) → 401; bearer from the admin client → 401; expired bearer → 401; cookie POST with foreign Origin → 403, bearer POST without Origin → 200; `disabled customer is signed out on next request` (row deleted, 401); mobile sign-in fires `afterSignIn` exactly once (`method` from the interaction, `clientId` mobile) when the code is exchanged; `POST /api/customer/auth/logout` with a bearer revokes the grant (refresh token then fails) and fires `afterSignOut`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (bearer via `provider.AccessToken.find(token)`, check `realmOf(token.clientId) === 'customer'`, `isValid`, account active). **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): customer guard for cookie and bearer`

### Task 11: Customer account routes

**Files:** Create `packages/oauth2/src/customers/account.controller.ts` · Test `packages/oauth2/test/integration/customer-account.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 6, 10.
- Produces: `POST /api/customer/account/password` `{ currentPassword?, newPassword }` → `204` (`currentPassword` required when one is set, else `invalid_credentials`; min length = admin `password.minLength`); `POST /api/customer/auth/password-reset` `{ identifier }` (public) → `202`; `POST /api/customer/auth/password-reset/confirm` `{ identifier, code, newPassword }` (public) → `204`, ends all sessions and grants of the customer; `PATCH /api/customer/account` `{ name }` → customer; `POST /api/customer/account/identifiers` `{ identifier }` → `202` (owned by another customer: no code, same answer); `POST /api/customer/account/identifiers/verify` `{ identifier, code }` → customer; `DELETE /api/customer/account/identifiers/:id` → customer. `afterPasswordChange` with `reason`.
- [ ] **Step 1: Failing tests** — set (no current) → sign in with password works; change with wrong current → 401; reset flow ends an existing session (old cookie → 401); adding an email owned by someone else → `202` then verify `123456` → `invalid_code`; add + verify email then password sign-in by email works; delete last verified → `409 last_identifier`; reset for unknown identifier → `202`, nothing stored.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(oauth2): customer account, password reset and identifiers`

### Task 12: Admin customers API

**Files:** Create `packages/oauth2/src/customers/customers-admin.controller.ts` · Test `packages/oauth2/test/integration/customers-admin.test.ts`

**Interfaces:**
- Produces: `GET /api/admin/customers?q=&limit=&offset=` (`customers.read`; `q` matches normalized identifier prefix or name) → `{ data: Customer[], meta: { total, limit, offset } }`; `GET /api/admin/customers/:id` (`customers.read`); `PATCH /api/admin/customers/:id` `{ status?, name? }` (`customers.manage`; disabling ends sessions + provider grants); audit `customer.update` with `actor_id`.
- [ ] **Step 1: Failing tests** — search by `0912` finds `+84912…`; contenter (no permission) → 403; disable → that customer's cookie → 401.
- [ ] **Step 2–4:** run FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(oauth2): admin customers API`

### Task 13: CORS origins (storage, API, middleware, web client sync)

**Files:**
- Create: `packages/oauth2/src/cors/cors-origins.service.ts`, `cors-origins.controller.ts`, `customer-cors.middleware.ts`
- Modify: `packages/oauth2/src/oauth2.module.ts` (apply middleware to `/oauth2/token`, `/oauth2/token/revocation`, `/oauth2/me`, `/api/customer/*path`), `packages/core/src/http/content-cors.middleware.ts`, `packages/core/src/opencloudcms.module.ts` (apply customer CORS also to `/api/store/*path`)
- Test: `packages/oauth2/test/integration/cors-origins.test.ts`, extend `packages/core/test/integration/http.test.ts`

**Interfaces:**
- Produces:
  - `interface CorsOrigin { id: string; origin: string; label: string; allowContent: boolean; allowCustomer: boolean; redirectUris: string[] }`
  - `CorsOriginsService.list()`, `create(input, actorId)`, `update(id, patch, actorId)`, `remove(id, actorId)`, `allows(origin: string, scope: 'content' | 'customer'): Promise<boolean>` (cached 30 s, refreshed on own writes; config `cors.origins` count as content-scope), `webRedirectUris(): Promise<string[]>`; after each write calls `ProviderService.syncWebClient`
  - Routes `GET/POST /api/admin/cors-origins`, `PATCH/DELETE /api/admin/cors-origins/:id` (`settings.cors`); validation: origin `scheme://host[:port]` lower-cased, no path; `https` unless `localhost`/`127.0.0.1` (`422 invalid_origin`); every redirect URI shares the origin (`422 invalid_redirect_uri`); duplicate origin `409 origin_taken`. Audit `cors.create|update|delete`.
  - `customerCorsMiddleware(service)` — headers per Global Constraints; preflight `204`; disallowed origin → no CORS headers.
- [ ] **Step 1: Failing tests** — create `https://shop.example` (customer scope) → preflight `OPTIONS /api/customer/auth/me` has `Access-Control-Allow-Origin: https://shop.example`, no `Allow-Credentials`, `Vary: Origin`; content-only origin gets no customer CORS; `/api/content` honours a DB origin with content scope; `http://shop.example` → `invalid_origin`; redirect on another host → `invalid_redirect_uri`; after adding redirect URIs, authorize with `opencloudcms-storefront-web` + that URI works; delete → preflight gets no CORS headers (after own write, immediately).
- [ ] **Step 2–4:** FAIL → implement → PASS (also run `packages/core` http tests).
- [ ] **Step 5: Commit** `feat: CORS origins managed in the admin`

### Task 14: Module wiring, core passthrough, admin UI pages

**Files:**
- Modify: `packages/oauth2/src/oauth2.module.ts` (`OAuth2ModuleOptions.authHooks?: AuthHooks[]`, `otp?: OtpOptions`, providers for Tasks 4–13, boot guard call in `onModuleInit` of a small `StorefrontBootCheck` provider), `packages/oauth2/src/index.ts` (export public API: `defineAuthHooks`, `AuthHookError`, `RandomOtpGenerator`, `FixedOtpGenerator`, `ConsoleOtpSender`, types, decorators, `CustomerAuthenticator`, `CorsOriginsService`), `packages/core/src/options.ts` (`authHooks?`, `otp?`), `packages/core/src/opencloudcms.module.ts`, `packages/core/src/index.ts` (re-export the oauth2 public names above)
- Create: `packages/core/admin/src/pages/CustomerSignIn.tsx`, `packages/core/admin/src/pages/CorsSettings.tsx`; modify `navigation.ts` (items `/settings/customer-sign-in` permission `settings.customer-auth`, `/settings/cors` permission `settings.cors`), `router/routes.tsx`, admin i18n (en-US, vi-VN)
- Test: `packages/core/test/integration/auth-wiring.test.ts` (extend), `packages/core/test/admin/customer-sign-in.test.ts`, `packages/core/test/admin/cors-settings.test.ts`
- [ ] **Step 1: Failing tests** — core app with `authHooks` and `otp` passes them through (OTP flow uses the given generator); production env + `FixedOtpGenerator` + storefront enabled → app refuses to start with the ConfigError message; admin pages: Customer sign-in shows the two kinds with OTP/password toggles, saving a change that affects customers shows the confirm with the preview count before PUT; CORS page lists DB origins (editable) and config origins (read-only), adds an origin with redirect URIs, shows `invalid_origin` inline.
- [ ] **Step 2–4:** FAIL → implement (follow `Users.tsx` / `Languages.tsx` patterns) → PASS, plus `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat: wire customer auth through core and add admin settings pages`

### Task 15: my-store example and docs

**Files:**
- Modify: `examples/my-store/src/content-types/order/order.schema.ts` (`customerId: f.text({ id: 'fld_order_customer', readOnly: true, indexed: true })`) + generated migration via `opencloudcms migrate:create`; `examples/my-store/opencloudcms.config.ts` (`auth: { storefront: { enabled: true } }`); `examples/my-store/src/app.module.ts` (`authHooks`, dev `otp` with `FixedOtpGenerator('123456')` + `ConsoleOtpSender`, `StoreModule`); `examples/my-store/src/extensions/index.ts`
- Create: `examples/my-store/src/extensions/order/order.hooks.ts` (`afterCreate` logs the order code), `examples/my-store/src/extensions/auth.hooks.ts` (logs sign-up / sign-in), `examples/my-store/src/store/store.module.ts`, `store/orders.controller.ts` (`@CustomerAuth()`: `POST /api/store/orders` `{ items: { productId, qty }[] }` — prices read from published products, `code` generated, written with `PrivateEntriesService.create('order', …, { customer })`; `GET /api/store/orders` own orders by `customerId`; `GET /api/store/orders/:code` own only, else 404), `examples/my-store/app/(site)/account/login/page.tsx` (reads `/api/customer/auth/methods`, OTP and password forms posting to the interaction routes with `uid`), `app/(site)/account/page.tsx` (orders, password set/change, sign out), `app/(site)/account/orders/[code]/page.tsx`
- Modify docs: `packages/oauth2/README.md` (clients, realms, customer endpoints, OTP, CORS, settings), root `README.md` (customer auth overview, `src/extensions/auth.hooks.ts`), `CHANGELOG.md`
- Test: `examples/my-store` smoke test in `packages/core/test/integration/` is not required; add `packages/oauth2/test/e2e/customer-full-flow.test.ts`: OTP sign-up by phone → BFF session → create a private entry for the customer through a test `@CustomerAuth` route → list own → sign out → bearer flow with the mobile client.
- [ ] **Step 1: Failing e2e test.** **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** example + docs.
- [ ] **Step 4: Run** `pnpm test` and `pnpm typecheck` — PASS. Manually: `docker compose up -d`, run my-store, sign in with `0912345678` / `123456` (code in server log), place an order, see it in `/account` and in the admin (Order list shows `customerId`).
- [ ] **Step 5: Commit** `feat(my-store): customer sign-in, orders and account pages`
