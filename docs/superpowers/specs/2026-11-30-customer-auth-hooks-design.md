# Customer sign-in (multi-client OAuth2) and lifecycle hooks — design

Date: 2026-11-30 · Status: draft · Branch: `feat/customer-auth-hooks` (from `main` 41e3e4e)

## Intent

A storefront built on OpenCloudCMS (e.g. `examples/my-store`) needs **customers**: a shopper must sign in before
placing an order, and the order must belong to that shopper. Today `@opencloudcms/oauth2` only knows admin users
(one OAuth client `opencloudcms-admin`, one account table `auth_users`); the auth spec of 2026-10-14 explicitly left
"end-user / customer identity" out of scope.

The user chose to **upgrade the embedded OAuth2/OIDC server to serve several clients** rather than add a separate
lightweight customer login, because a mobile app or a storefront on another domain must be able to sign customers
in with standard OAuth (authorization code + PKCE). Customers sign in with **phone number or email**, by **OTP or
password** (both supported); **the admin decides which kinds and methods are on**. Real SMS/email delivery is not available yet: OTP **creation** and OTP **delivery** are
two separate, pluggable parts, and for now a fake generator produces `123456` and a fake sender logs it.

Alongside, entry lifecycle hooks (`defineHooks`) get the missing events the checkout needs (`afterCreate`,
`afterUpdate`, workflow transitions, the acting user), and a new set of **customer auth hooks** (sign-up, sign-in,
sign-out, password changes) lets projects react to account events.

Test target in `examples/my-store`: a shopper opens `/account/login`, enters a phone number, receives `123456` in the
server log, signs in (account created on first sign-in), places an order through `POST /api/store/orders` that is
stored with their `customerId`, sees it in `GET /api/store/orders`, signs out. The same customer can set a password and
sign in with email + password. An admin session never works on `/api/customer/**` customer routes and a customer session
never works on any admin route.

## Goals

1. **Multi-client provider.** Clients are data, not a constant: the admin client plus, when enabled, two storefront
   clients — `opencloudcms-storefront` (confidential, used by the site's BFF in the same app) and
   `opencloudcms-storefront-mobile` (public, PKCE, no secret, redirect URIs from config, refresh tokens), and
   `opencloudcms-storefront-web` (public, PKCE, for browser storefronts on **another domain**; its redirect URIs are
   managed in the admin, see goal 14). Every
   `ADMIN_CLIENT_ID` special case in `provider.factory.ts` becomes a per-client property.
2. **Account realms.** Each client belongs to a realm: `admin` → `auth_users`, `customer` → `auth_customers`.
   `findAccount`, `loadExistingGrant`, the interaction routes and the guards all resolve the realm from the client, so
   an account of one realm can never obtain tokens or sessions for a client of the other.
3. **Customer identifiers.** A customer has one or more identifiers: `email` (lower-cased, trimmed) and/or `phone`
   (normalized to E.164; Vietnamese `0xxxxxxxxx` → `+84xxxxxxxxx`, default region configurable). An identifier
   belongs to at most one customer.
4. **OTP sign-in (passwordless).** Request a code for an identifier, verify it; first successful verification of an
   unknown identifier **creates the customer** (sign-up). Codes: stored as HMAC, expire (default 5 min), single use,
   limited attempts (default 5), resend cooldown (default 60 s), rate limited per identifier and per IP.
5. **Password sign-in.** Identifier (phone or email) + password. A customer may have no password (OTP-only). Signed-in
   customers can set a password (if none) or change it (current password required). **Forgot password** = OTP with
   purpose `reset`, then a new password; this ends all the customer's sessions.
6. **OTP is two parts.**
   - **Part 1 — `OtpService` (in oauth2):** issue (generate via `OtpGenerator`, store hash, hand to sender) and
     verify (compare with stored hash). Verification never knows any fixed code.
   - **Part 2 — `OtpSender`:** `send({ channel: 'sms' | 'email', to, code, purpose, locale })`, one sender per
     channel, supplied by the project.
   - Shipped implementations: `RandomOtpGenerator` (6 digits, crypto random), `FixedOtpGenerator(code)` (fake),
     `ConsoleOtpSender` (logs `to` and `code`).
   - **Production guard:** with `NODE_ENV=production` the app refuses to start if a storefront client is enabled and
     the generator is `FixedOtpGenerator` or any channel uses `ConsoleOtpSender` (or has no sender).
7. **Storefront session for the site (BFF).** `GET /api/customer/auth/login`, `GET /api/customer/auth/callback`,
   `GET /api/customer/auth/me`, `POST /api/customer/auth/logout`, same design as the admin BFF but its own cookie
   `oc_customer` (httpOnly, `path=/`), its own login-state cookie, and its own table `auth_customer_sessions`.
8. **Mobile / other-domain access.** Standard `/oauth2/auth` (system browser → the site's login page),
   `/oauth2/token`, `/oauth2/token/revocation`. Customer API routes accept `Authorization: Bearer <access token>`
   (validated in-process against the provider) as well as the `oc_customer` cookie.
9. **Guards.** `@CustomerAuth()` on a handler/controller: authenticated by the customer realm only (cookie or bearer),
   `@CurrentCustomer()` gives `{ id, name, identifiers: { kind, value, verified }[] }`. Without it, every `/api/**`
   route keeps today's admin behaviour; a customer cookie or bearer token never satisfies it.
10. **Admin management of customers (API).** `GET /api/admin/customers` (search by identifier, paginate),
    `GET /api/admin/customers/:id`, `PATCH /api/admin/customers/:id` (`status: active|disabled`, `name`). Disabling
    ends all the customer's sessions and grants. New permissions `customers.read`, `customers.manage`.
11. **Entry lifecycle hooks, completed** (in `@opencloudcms/core`, `EntryHooks`):
    - `afterCreate(entry, ctx)` and `afterUpdate(entry, ctx & { documentId })` — after commit, `entry` is the saved
      draft as the API returns it.
    - `beforeTransition(documentId, action, ctx)` / `afterTransition(documentId, action, ctx)` for
      `submit | withdraw | reject` (approve is a publish and keeps its publish hooks).
    - `ctx.actor`: `{ kind: 'admin', id } | { kind: 'customer', id } | { kind: 'system' }` on every hook.
      `PrivateEntriesService` calls take an optional `customer` to set it.
12. **Customer auth hooks** (in `@opencloudcms/oauth2`), registered with `defineAuthHooks({...})` from
    `src/extensions/auth.hooks.ts`:
    - `beforeSignUp(input, ctx)` — `input = { identifier: { kind, value }, name? }`; may return modified input
      (e.g. a default name); throw to refuse.
    - `afterSignUp(customer, ctx)`, `afterSignIn(customer, ctx & { method: 'otp' | 'password', clientId })`,
      `afterSignOut(customer, ctx & { clientId })`, `afterPasswordChange(customer, ctx & { reason: 'set' | 'change' | 'reset' })`.
    - `ctx = { db, ip?, userAgent? }`. Hooks run after the change is committed.
14. **CORS managed in the admin.** Settings → *CORS & client apps* (permission `settings.cors`), stored in the
    database, applied without restart:
    - A list of **allowed origins** (exact `scheme://host[:port]`; `https` required except `localhost`/`127.0.0.1`),
      each with a label and what it may call: **Content API** (`/api/content/**`, read-only, as today) and/or
      **Customer API & sign-in** (`/oauth2/token`, `/oauth2/token/revocation`, `/oauth2/me`-style userinfo,
      `/api/customer/**`, and project routes under `/api/store/**` — the convention for a project's customer routes;
      customer-scope CORS is applied to that prefix only, so a `@CustomerAuth()` route elsewhere gets none).
    - Per origin with *Customer API & sign-in*: its **redirect URIs** (must share the origin), which become the
      `opencloudcms-storefront-web` client's `redirect_uris` (and its post-logout URIs).
    - Cross-origin calls carry `Authorization: Bearer`; CORS answers never allow credentials (no cookies cross-origin).
      Allowed methods: content `GET, HEAD, OPTIONS`; customer `GET, POST, PATCH, DELETE, OPTIONS`; allowed headers
      `Authorization, Content-Type`; `Vary: Origin` always.
    - Origins from code config (`cors.origins`) stay valid, are merged in and shown read-only in the page.
    - API: `GET/POST /api/admin/cors-origins`, `PATCH/DELETE /api/admin/cors-origins/:id`; changes audited
      (`cors.create|update|delete`). Each instance re-reads the list at most every 30 s (and immediately on its own
      writes), so a change reaches all instances within 30 s.
15. **Sign-in methods configured by the admin.** Settings → *Customer sign-in* (permission `settings.customer-auth`),
    stored in the database, applied without restart. For each identifier kind (**email**, **phone**): enabled or not,
    and which methods it allows (**OTP**, **password**). Defaults on first boot: phone + email enabled, both methods.
    - A kind that is off is refused everywhere it is used (OTP request, password sign-in, password reset, adding an
      identifier) with `422 identifier_kind_disabled`. This reveals the configuration, not whether an account exists.
      A method that is off for a kind answers `422 method_disabled`.
    - At least one kind with at least one method must stay on (`422 no_sign_in_method`).
    - Turning a kind off does not delete identifiers. The page shows how many customers would have no usable sign-in
      left, and asks the admin to confirm.
    - Production: enabling a kind whose OTP channel has no real sender (none, or `ConsoleOtpSender`) is refused with
      `409 otp_sender_missing`. The boot guard of goal 6 only checks channels that are enabled.
    - Public `GET /api/customer/auth/methods` → `{ email: { otp, password } | null, phone: { otp, password } | null }`,
      so login pages (the site's and apps') show only what is on.
    - API: `GET/PUT /api/admin/customer-auth/settings`; changes audited (`customer_auth.settings_update`). Same 30 s
      re-read rule as CORS.
16. **my-store example.** `/account/login` page (reads `GET /api/customer/auth/methods`; shows only the enabled kinds and methods),
    `/account` page (orders, set/change password, sign out), `order` gets `customerId` (`f.text`, `readOnly`,
    `indexed`), a `StoreModule` with `POST /api/store/orders` (`@CustomerAuth()`, prices recomputed server-side,
    written through `PrivateEntriesService` with `customer`) and `GET /api/store/orders` (own orders only), an
    `order.hooks.ts` using `afterCreate`, an `auth.hooks.ts` logging sign-up/sign-in, and dev wiring of
    `FixedOtpGenerator('123456')` + `ConsoleOtpSender`.

## Non-goals

- Social sign-in (Google, Facebook) for customers. The generic OIDC IdP stays admin-only for now; the realm design
  must not prevent adding it later.
- Real SMS / email providers (only the interface and the fake/console implementations).
- Admin UI pages for customers (API only this round; the CORS and customer sign-in settings pages are the only new admin UI).
- Carts, payments, guest checkout, addresses.
- New OAuth clients at runtime (dynamic client registration). The four clients are fixed; only the web client's redirect URIs (and the CORS origins) are edited in the admin.
- Customer accounts in the admin groups/permissions model.

## Anti-goals (failure even if it "works")

- A customer session, cookie or token reaching any admin route, or an admin account obtaining storefront tokens (or
  the reverse) through a shared provider session.
- `123456` (or any fake) accepted in production.
- An OTP or password endpoint that tells an attacker whether an identifier has an account (responses and timing are
  the same for known and unknown identifiers; OTP send always answers `202`).
- Tokens reaching the browser for the same-app site (the BFF keeps them server-side, as for admin).
- Changing the admin login flow's behaviour or breaking existing admin sessions / tests.
- Breaking existing `defineHooks` files: all new hook members are optional, existing ones keep their signatures.

## Constraints

- `@opencloudcms/oauth2` must not depend on `@opencloudcms/core` (today's rule). Customer auth hooks therefore live
  in oauth2; core passes them through (`OpenCloudCmsModuleOptions.authHooks`, `OpenCloudCmsModuleOptions.otp`).
- oidc-provider v9 is the engine; customer sign-in finishes an oidc-provider interaction like the admin password
  login (`interactionResult({ login: { accountId } })`).
- New tables go in a new core migration `oauth2_0004_customers` registered like the others.
- Rate limiter is the existing in-memory `RateLimiter` (per instance), same as admin login.
- Existing security rules hold: same-origin check on browser writes, `Cache-Control: no-store` on auth answers,
  error JSON `{ error: { code, message } }`, audit events, secrets derived from `OPENCLOUDCMS_SECRET` via HKDF.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Upgrade the embedded OAuth2 server to multiple clients with account realms; customers sign in through OIDC interactions; the site uses a BFF, mobile uses PKCE. | More change in sensitive auth code, but one standard sign-in for site, mobile app and other domains. |
| B | A separate customer-auth module (cookie sessions, no OAuth). | Faster, admin auth untouched; a mobile app would later need a second, non-standard token mechanism. |
| C | Customers as `auth_users` with a "customer" group. | Least code, but customers share the admin account table and guard; any route without `@RequirePermission` would accept them. Rejected (anti-goal 1). |

The user picked **A** because a mobile app / separate-domain frontend is planned.

## Design

### Data (migration `oauth2_0004_customers`)

- `auth_customers`: `id uuid pk`, `name text null`, `password_hash text null`, `status text default 'active'`,
  `last_login_at`, `created_at`, `updated_at`.
- `auth_customer_identifiers`: `id`, `customer_id → auth_customers (cascade)`, `kind 'email'|'phone'`, `value`
  (normalized), `verified_at null`, `created_at`; unique `(kind, value)`.
- `auth_customer_otps`: `id`, `purpose 'login'|'reset'`, `kind`, `value` (normalized identifier), `code_hash`
  (HMAC-SHA256 with an HKDF key `otp`), `attempts int`, `expires_at`, `consumed_at null`, `created_at`, `ip null`;
  index `(kind, value, purpose, created_at)`. Issuing a new code for the same identifier + purpose invalidates older
  unconsumed ones. Hourly cleanup (existing `CleanupService`) deletes expired rows.
- `auth_customer_sessions`: same columns as `auth_sessions`, `customer_id → auth_customers (cascade)`.
- `auth_customer_settings`: a single row (`id = 1`) with `methods jsonb`
  (`{ email: { enabled, otp, password }, phone: { enabled, otp, password } }`), `updated_at`, `updated_by`.
- `auth_cors_origins`: `id`, `origin` (unique, normalized lower-case, no trailing `/`), `label`, `allow_content bool`,
  `allow_customer bool`, `redirect_uris text[]`, `created_at`, `updated_at`. Lives in oauth2 (it serves the
  provider's CORS); core's `ContentCorsMiddleware` reads it through an exported `CorsOriginsService` merged with
  `cors.origins`.
- Audit: `auth_audit_events` gets nullable `customer_id`; events `customer.signup`, `customer.login_succeeded`,
  `customer.login_failed`, `customer.logout`, `customer.otp_sent`, `customer.password_set|changed|reset`,
  `customer.update` (admin).

### Clients and realms

`ClientSpec { id, realm: 'admin' | 'customer', kind: 'confidential' | 'public', redirectUris, refreshTokens,
loginPath }`. Built at boot from config:

```ts
// opencloudcms.config.ts → auth
storefront: {
  enabled: true,
  loginPath: '/account/login',          // interaction URL for customer clients
  phoneRegion: 'VN',                    // default region for local numbers
  mobile: { redirectUris: ['com.mystore.app:/oauth/callback'] }, // omit: no mobile client
  otp: { ttlSec: 300, maxAttempts: 5, resendSec: 60, perIdentifierPerHour: 5, perIpPerHour: 30 },
  // Customer session/token lifetimes, separate from the admin TTL settings (my call, from the review):
  ttl: { accessToken: 900, refreshToken: 7776000, sessionIdle: 2592000, sessionAbsolute: 7776000 }, // 15 min / 90 d / 30 d / 90 d
}
```

- `interactions.url` → `client.loginPath + '?uid=' + uid`.
- `findAccount(ctx, sub)` → looks up the account in the realm of `ctx.oidc.client`; other realm → `undefined`.
- `loadExistingGrant` grants the realm's fixed scopes (`openid profile email phone offline_access` for customers) to
  every configured client (no consent screen: all clients are first-party).
- Shared provider session: every BFF login request sends `prompt=login` (admin already forces a fresh login), and
  `findAccount` returning `undefined` for a foreign-realm session account must lead to a login prompt, never to
  tokens. A test covers: signed in as admin in the same browser → storefront authorize → login page, not tokens.
- `issueRefreshToken` / `expiresWithSession`: admin and storefront BFF as today's admin; mobile gets rotating refresh
  tokens bound to the grant, lifetime = `ttl.refreshToken` (clamped to absolute session TTL).
- Provider `ttl.*` callbacks pick the admin snapshot or `storefront.ttl` by the token's client (they receive the
  client in v9's `(ctx, token, client)` signature).
- Claims for customers: `sub`, `name`, `email`/`email_verified`, `phone_number`/`phone_number_verified`.

### Interaction routes (customer clients only)

All under `/oauth2/interaction/:uid/customer/*`, same-origin check, `no-store`; refused with `404` when the
interaction's client is not a customer client (and the admin `:uid/login` refuses customer interactions).

- `POST otp` `{ identifier }` → `202 { resendAfterSec }` always (unknown identifiers too; disabled accounts get no
  code but the same answer).
- `POST otp/verify` `{ identifier, code, name? }` → `{ redirectTo }`; every refusal (wrong code — attempt counted —,
  expired, too many attempts, no code issued) answers `401 invalid_code`, so the answer never tells them apart;
  `code_expired` is never surfaced to customers (the real reason is only audited); unknown identifier → `beforeSignUp`, create customer + verified
  identifier, `afterSignUp`; known → identifier marked verified. Then finish the interaction; `afterSignIn` fires when
  the BFF callback (site) or the token endpoint (mobile) completes — builder picks the exact point, it must fire once
  per sign-in.
- `POST password` `{ identifier, password }` → `{ redirectTo }`; failures `401 invalid_credentials` with dummy
  verification for unknown identifiers (as admin login).

### Customer API (`/api/customer/**`)

Owned by `@opencloudcms/oauth2` (fixed prefix, like `/api/auth`); projects keep `/api/store/**` for their own routes. `/api/customer/` is not a public prefix; handlers are `@CustomerAuth()` or `@Public()` explicitly.

- BFF: `GET /api/customer/auth/login?returnTo=` (public), `GET …/callback` (public), `GET …/me` (customer),
  `POST …/logout` (customer; revokes refresh token, ends provider session, deletes session row, `afterSignOut`).
- Mobile sign-out: token revocation endpoint + `POST /api/customer/auth/logout` with bearer also ends the grant.
- `POST /api/customer/account/password` `{ currentPassword?, newPassword }` (customer): `currentPassword` required when one is set.
- `POST /api/customer/auth/password-reset` `{ identifier }` (public) → `202`, sends `reset` OTP.
- `POST /api/customer/auth/password-reset/confirm` `{ identifier, code, newPassword }` (public) → `204`; ends all sessions/grants.
- `PATCH /api/customer/account` `{ name }` (customer).
- **Identifiers** *(my call, from the review)*: `POST /api/customer/account/identifiers` `{ identifier }` → `202`, sends a
  `verify` OTP (OTP purposes become `login | reset | verify`); `POST /api/customer/account/identifiers/verify`
  `{ identifier, code }` → adds it verified. An identifier owned by another customer gets the same `202` and no code
  (verification then fails as `invalid_code`), so nothing reveals who owns it. `DELETE
  /api/customer/account/identifiers/:id` allowed while at least one verified identifier remains. Password sign-in
  accepts verified identifiers only.

### Guards

`AuthGuard` keeps the admin path. When the handler/class has `@CustomerAuth()`, it delegates to
`CustomerAuthenticator`: bearer token (opaque access token looked up with `provider.AccessToken.find`, must be
unexpired, issued to a customer-realm client, account active) or `oc_customer` cookie (BFF session, same refresh and
idle/absolute rules as admin). Origin check applies to cookie-authenticated writes only (bearer requests are not
CSRF-able). `req.customer` set; `req.user` never set.

### Lifecycle hooks (core)

- `EntryHooks` gains `afterCreate`, `afterUpdate`, `beforeTransition`, `afterTransition`; `HookContext` gains
  `actor`. Admin controllers pass the admin user; `PrivateEntriesService` options gain `customer?: { id }`.
- Error semantics unchanged: a `before*` throw aborts; an `after*` throw propagates as the request error even though
  the change is committed (same as today's `afterPublish`) — documented in the README hook section.

### Customer auth hooks (oauth2)

`defineAuthHooks(hooks): AuthHooks`, passed as `OAuth2ModuleOptions.authHooks?: AuthHooks[]` (core forwards
`OpenCloudCmsModuleOptions.authHooks`). Run in registration order. `before*` may throw `AuthHookError(code, message)`
→ `422 { error: { code } }`; other throws → `500`. `after*` errors are logged and do **not** fail the sign-in (the
customer is already signed in; differs from entry hooks on purpose, the builder documents it).

### OTP wiring

```ts
// examples/my-store/src/app.module.ts (dev)
OpenCloudCmsModule.forRoot({
  ...,
  authHooks,
  otp: {
    generator: new FixedOtpGenerator('123456'),
    senders: { sms: new ConsoleOtpSender(), email: new ConsoleOtpSender() },
  },
});
```

**Enumeration safety** *(my call, from the review)*: every OTP request answers `202` immediately and the code is
handed to the sender in the background, for known, unknown and disabled identifiers alike (for the last two no code is
created or sent). A sender failure is logged and audited (`customer.otp_failed`), never surfaced to the caller.

Default when `otp` is omitted: `RandomOtpGenerator` and `ConsoleOtpSender` outside production; in production no
default sender → boot error naming the missing channel.

## Left to the builder

- File layout inside `packages/oauth2/src` (suggested: `customers/`, `otp/`, `clients/`), naming of services.
- Whether `SessionStore` is generalized over table name or duplicated for customers.
- Phone normalization library (`libphonenumber-js` suggested) vs a small VN-first normalizer.
- Exact point where `afterSignIn` fires (must be once per sign-in, after the session/tokens exist).
- Design of the my-store login/account pages (follow the site's existing styling).
- README and CHANGELOG updates (`@opencloudcms/oauth2` README: clients, realms, customer endpoints, OTP; root README
  hook section).
