# @opencloudcms/oauth2

Authentication for OpenCloudCMS: an embedded OAuth2/OIDC authorization server (`oidc-provider`) plus
backends-for-frontend (BFF) that keep all tokens on the server. The admin browser only ever holds an opaque,
httpOnly `oc_session` cookie; a storefront's shoppers (customers) get their own `oc_customer` cookie, and mobile apps
or storefronts on another domain use standard authorization code + PKCE.

- Authorization code + PKCE (S256 only), `refresh_token` grant, several clients in two account realms (admin users,
  storefront customers), see [Clients and realms](#clients-and-realms).
- Local email/password (argon2id) and an optional generic OIDC identity provider.
- Permission groups (`super-admin` system group, `contenter`, `reviewer`), `@RequirePermission(...)`, user management API, first-run setup, audit events.
- Global `AuthGuard` on every `/api/**` route (opt out per handler with `@Public()`).
- Hourly cleanup of expired sessions and provider payloads.
- Storefront customers: phone or email, one-time code (OTP, pluggable generator and senders) or password,
  `@CustomerAuth()` routes, customer auth hooks, sign-in methods and CORS origins managed in the admin. A project's
  own customer routes go under `/api/store/**`: that is the only project prefix that gets customer-scope CORS.

## Wiring

```ts
import { OPENCLOUDCMS_DB } from '@opencloudcms/core';
import { OAuth2Module } from '@opencloudcms/oauth2';

@Module({
  imports: [
    OpenCloudCmsModule.forRoot({ /* ... */ }),
    OAuth2Module.forRoot({
      dbToken: OPENCLOUDCMS_DB,     // DI token of the app's Kysely instance
      auth: { /* non-secret auth options (the `auth` option of OpenCloudCmsModule.forRoot) */ },
      publicPathPrefixes: ['/api/content/'], // default, see below
    }),
  ],
})
export class AppModule {}
```

The package does not depend on `@opencloudcms/core`; you hand it the Kysely token.

Create the host app with `NestFactory.create(AppModule, { bodyParser: false })`. oidc-provider must read its
own request bodies, so Nest's default parser cannot run on `/oauth2`; `@opencloudcms/core` registers the JSON and
urlencoded parsers for the rest of the app (it skips `/oauth2/*` except the `/oauth2/interaction/*`
controllers, which need JSON). Without `bodyParser: false`, oidc-provider warns "already parsed request body
detected" (once) and falls back to the body Nest already parsed. It keeps working, but set the option so
oidc-provider reads its own requests as designed.

### Migrations

Importing `@opencloudcms/oauth2` registers its core migrations (`oauth2_0001_init`, `oauth2_0002_user_locale`,
`oauth2_0003_groups`, `oauth2_0004_customers`) with `@opencloudcms/db`'s
`coreMigrator()`. Any process that runs migrations must therefore load the package first:

- The `opencloudcms` CLI and `@opencloudcms/core` do this themselves (`import '@opencloudcms/oauth2/migrations'`, a
  Nest-free side-effect entry), so `opencloudcms migrate:up` / `migrate:status`, `autoMigrate` and the Content
  Type Builder all see `core/oauth2_0001_init`.
- In your own scripts that use `@opencloudcms/db` without `@opencloudcms/core`, import `@opencloudcms/oauth2` (or
  `@opencloudcms/oauth2/migrations`) **before** calling `coreMigrator(...)`, otherwise Kysely reports a missing
  migration.

## Configuration

`OPENCLOUDCMS_SECRET` is mandatory. `OPENCLOUDCMS_PUBLIC_URL` is optional outside production (default
`http://localhost:${PORT ?? 4000}`) and mandatory when `NODE_ENV=production`; the app refuses to start without them.
Env values override the `auth` option (of `OpenCloudCmsModule.forRoot`, or `OAuth2Module.forRoot` when wired by hand).

| Key | Default | Env |
|---|---|---|
| `publicUrl` | dev: `http://localhost:${PORT ?? 4000}`; production: required | `OPENCLOUDCMS_PUBLIC_URL` (issuer is `<publicUrl>/oauth2`; a trailing `/` is ignored) |
| secret | required, at least 32 bytes | `OPENCLOUDCMS_SECRET` |
| `ttl.accessToken` | 900 s | `OPENCLOUDCMS_AUTH_TTL_ACCESS` |
| `ttl.refreshToken` | 30 days | `OPENCLOUDCMS_AUTH_TTL_REFRESH` (clamped to the absolute session TTL) |
| `ttl.sessionIdle` | 7 days | `OPENCLOUDCMS_AUTH_TTL_SESSION_IDLE` |
| `ttl.sessionAbsolute` | 30 days | `OPENCLOUDCMS_AUTH_TTL_SESSION_ABSOLUTE` |
| `ttl.authorizationCode` | 60 s | config only |
| `ttl.interaction` | 10 min | config only |
| `password.minLength` | 12 (max 256) | config only |
| `rateLimit.login` | 5 / 15 min per email, 20 / 15 min per IP | config only |
| `idp.oidc` | disabled | `OPENCLOUDCMS_IDP_OIDC_ISSUER`, `OPENCLOUDCMS_IDP_OIDC_CLIENT_ID`, `OPENCLOUDCMS_IDP_OIDC_CLIENT_SECRET`, `OPENCLOUDCMS_IDP_OIDC_LABEL` |
| admin seed | none | `OPENCLOUDCMS_ADMIN_EMAIL`, `OPENCLOUDCMS_ADMIN_PASSWORD`, `OPENCLOUDCMS_ADMIN_NAME`, `OPENCLOUDCMS_ADMIN_FORCE_RESET` |
| `storefront.enabled` | `false` | config only (customer clients, routes and tables in use) |
| `storefront.loginPath` | `/account/login` | config only (the site's sign-in page; the provider sends `?uid=<interaction>`) |
| `storefront.phoneRegion` | `VN` | config only (region of phone numbers typed without `+`) |
| `storefront.mobile.redirectUris` | none (no mobile client) | config only |
| `storefront.otp` | `ttlSec: 300`, `maxAttempts: 5`, `resendSec: 60`, `perIdentifierPerHour: 5`, `perIpPerHour: 30` | config only |
| `storefront.ttl` | `accessToken: 900`, `refreshToken: 7776000` (90 days), `sessionIdle: 2592000` (30 days), `sessionAbsolute: 7776000` | config only; separate from the admin TTLs |

The BFF always calls its own provider at `http://127.0.0.1:${PORT ?? 4000}` (with the public URL's
`X-Forwarded-Proto`/`X-Forwarded-Host`; for an http public URL the provider applies that host only to
loopback peers, and only when it equals the public URL's host). There is no `internalUrl` setting and no `OPENCLOUDCMS_INTERNAL_URL`
(removed; a leftover value is ignored).

The rate limiter is in memory, so limits are per instance. It tracks at most 10 000 keys and drops the
oldest when full.

## Endpoints

| Route | Purpose |
|---|---|
| `GET /api/auth/setup`, `POST /api/auth/setup` | First-run state / create the first super admin (public) |
| `GET /api/auth/login`, `GET /api/auth/callback` | Start / finish the browser login (BFF) |
| `GET /api/auth/me`, `POST /api/auth/logout` | Current user / end the session |
| `POST /api/auth/password` | Change own password |
| `GET/POST /api/admin/users`, `PATCH/DELETE /api/admin/users/:id`, `POST /api/admin/users/:id/password`, `DELETE /api/admin/users/:id/identities/:identityId` | User management (`settings.users`); create needs `groupIds` (≥ 1), `PATCH` takes `groupIds?` |
| `GET /api/admin/groups` | Groups with `roles` and `userCount` (`settings.groups` or `settings.users`) |
| `POST /api/admin/groups`, `PATCH/DELETE /api/admin/groups/:id`, `GET /api/admin/permissions` | Group management (`settings.groups`) |
| `/oauth2/*` | The OIDC provider (discovery, auth, token, jwks, end_session) and login interaction (`/oauth2/interaction/:uid`) |
| `/oauth2/interaction/:uid/idp/:provider`, `/oauth2/idp/:provider/callback` | External IdP sign-in |
| `GET /api/admin/customers?q=&limit=&offset=`, `GET /api/admin/customers/:id` | Customers, searched by identifier (`customers.read`) |
| `PATCH /api/admin/customers/:id` `{ status?: 'active' \| 'disabled', name? }` | Disable / rename a customer; disabling ends their sessions and grants (`customers.manage`) |
| `GET/PUT /api/admin/customer-auth/settings`, `POST …/preview` | Customer sign-in methods (`settings.customer-auth`), see [Admin settings](#admin-settings-customer-sign-in-and-cors) |
| `GET/POST /api/admin/cors-origins`, `PATCH/DELETE /api/admin/cors-origins/:id` | CORS origins and web redirect URIs (`settings.cors`) |

The customer routes (`/api/customer/**`, `/oauth2/interaction/:uid/customer/*`) are listed in
[Customer endpoints](#customer-endpoints).

Errors under `/api/**` look like `{ "error": { "code", "message", "issues"? } }`; failures inside the redirect chain
answer `302 /admin/login?error=<code>`.

## Groups and permissions

Permissions are a fixed list (`PERMISSIONS` / `Permission`, defined in `@opencloudcms/schema` and re-exported here):
`content.read`, `content.create`, `content.update`, `content.delete`, `content.submit`, `content.publish`,
`settings.users`, `settings.groups`, `settings.content-types`, `settings.languages`, `customers.read`,
`customers.manage`, `settings.customer-auth`, `settings.cors`.

A **group** (`auth_groups`: `key`, `name`, `roles text[]`, `system`) holds a set of permissions; a user
(`auth_user_groups`) belongs to any number of groups and their effective permissions are the union, recomputed
on every request. Migration `oauth2_0003_groups` renames the former role tables to `auth_groups` and
`auth_user_groups` (`role_id` → `group_id`; see the root `CHANGELOG.md`), turns `super_admin` into the system group `super-admin` (existing
users keep it) and seeds two groups:

| Key | Name | Permissions |
|---|---|---|
| `super-admin` | Super Admin | all, including permissions added later (`system`: cannot be edited or deleted) |
| `contenter` | Contenter | `content.read`, `content.create`, `content.update`, `content.delete`, `content.submit` |
| `reviewer` | Reviewer | `content.read`, `content.update`, `content.publish` |

The setup wizard and the env admin seed put the user in `super-admin`. Removing the last active Super Admin
(removing the group, disabling or deleting the user) answers `409 last_super_admin`; the check holds row locks,
so two concurrent requests cannot both pass. Group keys match `^[a-z][a-z0-9-]{0,63}$` (taken → `409
group_key_taken`), names are 1–100 characters, unknown permissions → 422, changing a system group → `409
system_group`. Deleting a group removes it from its users.

Protect your own routes with `@RequirePermission(...)` (all listed permissions are required; on a class it
applies to every handler, and a method decorator adds to it). Missing → `403 { error: { code: 'forbidden',
message: 'Missing permission: <perm>' } }`; no session → 401. A route without the decorator needs only a
session. `@CurrentUser()` gives `{ id, email, name, locale, groups: { key, name }[], permissions, isSuperAdmin }`,
and `GET /api/auth/me` returns the same.

```ts
@RequirePermission('content.publish')
@Post('feeds/rebuild')
rebuild(@CurrentUser() user: RequestUser) { /* ... */ }
```

The former role decorator is removed (see the root `CHANGELOG.md`): guard each route with the permission it really needs.

**Escalation rules.** A user who is not a Super Admin (403 `forbidden` otherwise):

- cannot add to a group a permission they do not hold themselves (keeping or removing existing ones is fine);
- can only assign or remove (on create or `PATCH groupIds`) groups that are not `system` and whose permissions
  are all within their own;
- cannot modify a Super Admin user at all: no name/email/status/group change, password reset, identity unlink
  or delete.

These checks run before the last-Super-Admin rule. Group and user-group changes are audited (`group.create`,
`group.update`, `group.delete`, `user.groups.update`).

## Setup flow

1. Start the app against an empty database. `GET /api/auth/setup` returns `{ "required": true }` and every
   protected API answers `409 setup_required`.
2. `POST /api/auth/setup` with `{ email, name, password }` creates the first super admin (group `super-admin`). Afterwards it
   answers `409 setup_already_completed`.
3. Sign in through `GET /api/auth/login`. Access tokens refresh transparently on the server.

Alternatively seed the admin from env (`OPENCLOUDCMS_ADMIN_EMAIL`, `OPENCLOUDCMS_ADMIN_PASSWORD`, optional
`OPENCLOUDCMS_ADMIN_NAME`) at boot.

> **Warning: the setup wizard has no token.** While `auth_users` is empty, whoever reaches
> `POST /api/auth/setup` first becomes super admin. The only mitigation is a WARN log on every boot.
> In production, seed the admin through the environment variables above so the endpoint is never exposed
> on an empty database.

## Running behind a reverse proxy

The package does not call `app.set('trust proxy', ...)`. Blindly trusting `X-Forwarded-For` would let any
client spoof its IP and dodge the per-IP login limit. If you terminate TLS in a proxy, set it yourself with
the exact number of proxy hops:

```ts
const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
app.set('trust proxy', 1); // one proxy in front
```

> **Warning.** Without it, every request appears to come from the proxy: **all users share one per-IP rate-limit
> bucket** (admin login, customer sign-in, OTP requests), so a few clients can lock everybody out. Set
`OPENCLOUDCMS_PUBLIC_URL` to the public https origin; the BFF reaches the provider on the loopback address by
itself, so nothing else is needed.

With an **http** public URL, the provider takes `Host` from `X-Forwarded-Host` only for loopback peers and
only when the value equals the public URL's host (that is how the BFF's own calls are handled). A client
header passed through by a same-host proxy is ignored, so no extra proxy configuration is needed.

## Public path prefixes

`AuthGuard` protects every `/api/**` route, except routes whose path starts with one of
`publicPathPrefixes` (default `['/api/content/']`, the published-content delivery API). Matching is
case-insensitive, like Express routing, and needs the trailing slash: `/api/content/x` is public,
`/api/contents` is not. Pass `publicPathPrefixes: []` to protect everything.

## Recovery

There is no password reset by email. Another super admin can reset the password, or set
`OPENCLOUDCMS_ADMIN_EMAIL`, `OPENCLOUDCMS_ADMIN_PASSWORD` and `OPENCLOUDCMS_ADMIN_FORCE_RESET=true` for one boot to reset
that existing account's password and re-activate it (remove the flag and password variable afterwards, or it resets on every boot).

## Clients and realms

Clients are data, not a constant. Every client belongs to an **account realm**: `admin` (accounts in `auth_users`)
or `customer` (accounts in `auth_customers`). The account lookup, grants, interaction routes and guards all resolve
the realm from the client, so an account of one realm can never obtain tokens or sessions for a client of the other
(a browser signed in to the admin that opens a storefront authorize URL lands on the customer sign-in page).

| Client id | Realm | Kind | Redirect URIs | Present when |
|---|---|---|---|---|
| `opencloudcms-admin` | admin | confidential (BFF `/api/auth`) | `<publicUrl>/api/auth/callback` | always |
| `opencloudcms-storefront` | customer | confidential (the site's BFF `/api/customer/auth`; secret derived from `OPENCLOUDCMS_SECRET`) | `<publicUrl>/api/customer/auth/callback` | `storefront.enabled` |
| `opencloudcms-storefront-mobile` | customer | public, PKCE, refresh tokens | `storefront.mobile.redirectUris` | `storefront.enabled` and redirect URIs configured |
| `opencloudcms-storefront-web` | customer | public, PKCE, refresh tokens | the redirect URIs of the admin-managed CORS origins | `storefront.enabled` |

Customer clients get the scopes `openid profile email phone offline_access` and the storefront TTLs. Their
interaction URL is the site's `storefront.loginPath`.

## Customer sign-in (storefront)

```ts
// src/app.module.ts of a project
OpenCloudCmsModule.forRoot({
  // ...
  auth: { storefront: { enabled: true, mobile: { redirectUris: ['com.mystore.app:/oauth/callback'] } } },
  authHooks: [authHooks], // src/extensions/auth.hooks.ts
  otp: { senders: { sms: mySmsSender, email: myEmailSender } }, // generator: RandomOtpGenerator by default
});
```

A **customer** has one or more identifiers: `email` (trimmed, lower-cased) and/or `phone` (normalized to E.164 with
`storefront.phoneRegion`: `0912 345 678`, `84912345678` and `+84912345678` are the same number). An identifier
belongs to at most one customer. Customers sign in with:

- **a one-time code (OTP)**: request a code for an identifier, then verify it. The first successful verification of
  an unknown identifier creates the customer (sign-up). Codes are 6 digits, stored as HMAC-SHA256, single use,
  expire after `otp.ttlSec`, allow `otp.maxAttempts` attempts, can be re-sent after `otp.resendSec`, and are rate
  limited per identifier and per IP. A new code invalidates the previous one.
- **a password**: identifier + password, for a customer who set one (a customer may have none). Forgot password is a
  `reset` code followed by a new password; it ends all of the customer's sessions.

Requesting a code (sign-in or reset) answers `202` immediately for known, unknown and disabled identifiers alike;
sending runs in the background and a sender failure is only logged and audited (`customer.otp_failed`).

### The site (BFF)

`GET /api/customer/auth/login?returnTo=/account` starts the sign-in (as the confidential storefront client; tokens
never reach the browser). The provider redirects to `storefront.loginPath?uid=<uid>`, where the site's page posts
to the interaction routes below and follows the `redirectTo` they answer. The callback sets `oc_customer`
(httpOnly, `path=/`, its own table `auth_customer_sessions`) and redirects to `returnTo` (a same-site path).
Failures redirect to `storefront.loginPath?error=<code>`.

### Mobile apps and storefronts on another domain

Standard OAuth: open `/oauth2/auth` (system browser) with `client_id=opencloudcms-storefront-mobile` (or
`-web`), PKCE S256 and one of the client's redirect URIs; the provider shows the site's sign-in page; exchange the
code at `/oauth2/token`, refresh there, revoke at `/oauth2/token/revocation`. Customer routes accept the access token
as `Authorization: Bearer <token>`. A browser storefront on another domain needs its origin allowed with *Customer API
& sign-in* (see [Admin settings](#admin-settings-customer-sign-in-and-cors)); its redirect URIs become the web
client's.

### Customer endpoints

All answer `Cache-Control: no-store`; errors are `{ error: { code, message, issues? } }`. Cookie requests that
change something need a same-origin `Origin` header (`403 origin_mismatch`); bearer requests do not.

| Route | Purpose |
|---|---|
| `GET /api/customer/auth/methods` | Public: `{ email: { otp, password } \| null, phone: … \| null }`, the methods the admin turned on (`null` = kind off) |
| `GET /api/customer/auth/login?returnTo=`, `GET /api/customer/auth/callback` | Start / finish the site's sign-in (BFF) |
| `POST /oauth2/interaction/:uid/customer/otp` `{ identifier }` | Send a sign-in code → `202 { resendAfterSec }` |
| `POST /oauth2/interaction/:uid/customer/otp/verify` `{ identifier, code, name? }` | Verify it (unknown identifier: sign-up, `name` optional) → `{ redirectTo }` |
| `POST /oauth2/interaction/:uid/customer/password` `{ identifier, password }` | Password sign-in → `{ redirectTo }` |
| `GET /api/customer/auth/me` | `{ id, name, identifiers: { kind, value, verified }[] }` (cookie or bearer) |
| `POST /api/customer/auth/logout` | Cookie: ends the session and clears `oc_customer`; bearer: revokes the grant → `{ redirectTo }` |
| `POST /api/customer/account/password` `{ currentPassword?, newPassword }` | Set (no password yet) or change (current required; ends the other sessions) → 204 |
| `PATCH /api/customer/account` `{ name }` | Rename |
| `POST /api/customer/account/identifiers` `{ identifier }`, `POST …/identifiers/verify` `{ identifier, code }`, `DELETE …/identifiers/:id` | Add (verified by a code) / remove an identifier |
| `POST /api/customer/auth/password-reset` `{ identifier }`, `POST …/password-reset/confirm` `{ identifier, code, newPassword }` | Forgot password (public) |

Error codes: `invalid_identifier` 422, `identifier_kind_disabled` 422, `method_disabled` 422, `invalid_code` 401
(every refused code: wrong, expired, used up or never issued — customers never get `code_expired`; the real reason is
audited as `customer.otp_failed`), `invalid_credentials` 401, `account_disabled` 403, `rate_limited` 429 (`Retry-After`),
`unauthenticated` 401. An expired interaction answers `200 { redirectTo }` that starts over.

### Your own customer routes: `@CustomerAuth()`

The prefix `/api/customer/**` belongs to this package; put project routes under `/api/store/**`. That prefix is the
convention: `@opencloudcms/core` applies customer-scope CORS to `/api/store/**` only, so a `@CustomerAuth()` route
elsewhere still authenticates customers but cannot be called from another origin's browser.

```ts
import { CurrentCustomer, CustomerAuth, type RequestCustomer } from '@opencloudcms/core';

@CustomerAuth()
@Controller('api/store/orders')
export class OrdersController {
  @Get()
  list(@CurrentCustomer() customer: RequestCustomer) { /* customer.id, .name, .identifiers, .via, .clientId */ }
}
```

`@CustomerAuth()` (on a class or a handler, on any path) authenticates with the customer realm only: the
`oc_customer` cookie or a customer bearer token. An admin session never satisfies it, and a customer credential never
satisfies any other route (admin routes keep requiring an admin session). A disabled customer is signed out on their
next request. Never take the customer id from the request body: use `@CurrentCustomer()`.

### OTP: generator and senders

OTP has two pluggable parts. The `OtpService` issues and verifies codes; it never knows a fixed code.

- `generator: OtpGenerator` (`generate(): string`): `RandomOtpGenerator` (default, 6 crypto-random digits) or
  `FixedOtpGenerator('123456')` (development and tests).
- `senders: { sms?: OtpSender, email?: OtpSender }` (`send({ channel, to, code, purpose, locale })`): one per
  channel, supplied by the project (your SMS gateway, your mailer). `ConsoleOtpSender` logs the recipient and the code
  (development).

**Production guard.** With `NODE_ENV=production` and `storefront.enabled`, the app refuses to start if the
generator is `FixedOtpGenerator`, or if an **enabled** identifier kind's channel (`phone` → `sms`, `email` →
`email`) has no sender or a `ConsoleOtpSender`. Turning such a kind on later in the admin answers
`409 otp_sender_missing`.

### Customer auth hooks

```ts
// src/extensions/auth.hooks.ts
import { AuthHookError, defineAuthHooks } from '@opencloudcms/core';

export default defineAuthHooks({
  beforeSignUp: async (input) => ({ name: input.name ?? 'Shopper' }), // or throw new AuthHookError('code', 'message')
  afterSignUp: async (customer, ctx) => {},
  afterSignIn: async (customer, ctx) => {}, // ctx.method: 'otp' | 'password', ctx.clientId
  afterSignOut: async (customer, ctx) => {},
  afterPasswordChange: async (customer, ctx) => {}, // ctx.reason: 'set' | 'change' | 'reset'
});
```

Pass them as `authHooks: [...]`. `ctx = { db, ip?, userAgent? }`. `after*` hooks run after the change is committed;
a `beforeSignUp` that throws `AuthHookError(code, message)` refuses the sign-up with `422 <code>`.

`afterSignIn` fires once per completed sign-in: for the site, in the BFF callback; for the mobile and web clients, when
the client exchanges the authorization code at `/oauth2/token`. That includes **silent SSO**: when a web or mobile
client gets a code without the sign-in page (the customer still has a provider session), the code exchange fires
`afterSignIn` again, with the `method` of the original sign-in. Treat it as "a client obtained tokens for this
customer", not "the customer typed a code or password".

## Admin settings: customer sign-in and CORS

Both are stored in the database, audited and applied without a restart: each instance re-reads them at most every
30 s, and immediately after its own write.

**Settings → Customer sign-in** (`settings.customer-auth`; `GET/PUT /api/admin/customer-auth/settings`, audited
`customer_auth.settings_update`). For each identifier kind (email, phone): on or off, and which methods it allows
(OTP, password). Defaults: both kinds on with both methods. A kind that is off answers `422 identifier_kind_disabled`
wherever it is used; a method that is off answers `422 method_disabled`; at least one kind with one method must stay
on (`422 no_sign_in_method`). Turning a kind off keeps the identifiers; the page first shows how many customers would
be left without a usable sign-in (`POST …/preview`) and asks to confirm.

**Settings → CORS origins** (`settings.cors`; `/api/admin/cors-origins`, audited `cors.create|update|delete`).
Each allowed origin (exact `scheme://host[:port]`, `https` except `localhost` / `127.0.0.1`) has a label and what it
may call from a browser:

- **Content API**: `/api/content/**`, methods `GET, HEAD, OPTIONS`;
- **Customer API & sign-in**: `/oauth2/token`, `/oauth2/token/revocation`, userinfo, `/api/customer/**` and the
  project's routes under `/api/store/**` (only that prefix: a `@CustomerAuth()` route elsewhere gets no CORS), methods `GET, POST, PATCH, DELETE, OPTIONS`; plus its **redirect URIs** (same origin),
  which become the `opencloudcms-storefront-web` client's redirect and post-logout URIs.

CORS answers allow the headers `Authorization, Content-Type`, always send `Vary: Origin` and never allow credentials:
cross-origin calls use `Authorization: Bearer`, never cookies. Origins from code (`cors.origins` of
`OpenCloudCmsModule.forRoot`) stay valid with the content scope and are shown read-only on the page.

## API keys

Personal API keys let an agent (the MCP endpoint `/api/mcp`) act as a user. A key looks like `occ_<prefix>_<secret>`;
only a SHA-256 of the secret is stored, and the token is shown once, when the key is created.

| Route | Purpose |
|---|---|
| `GET /api/auth/api-keys` | Own keys: `id, name, prefix, permissions, allowPublish, allowDelete, expiresAt, lastUsedAt, createdAt, revokedAt` |
| `POST /api/auth/api-keys` `{ name, permissions?, allowPublish?, allowDelete?, expiresInDays?: 7\|30\|90\|365\|null }` | `201 { ...key, token }`; `permissions` must be within your own (`422`); default expiry 90 days; 10 per hour per user (`429 rate_limited`, `Retry-After`) |
| `DELETE /api/auth/api-keys/:id` | Revoke an own key (`204`) |
| `GET /api/admin/api-keys`, `DELETE /api/admin/api-keys/:id` | Everyone's keys (with `userId`, `userEmail`) / revoke one (`settings.users`) |
| `DELETE /api/admin/users/:id/api-keys` | Revoke all of a user's keys → `{ revoked: n }` (`settings.users`) |

These routes take an admin session only, never an API key; answers are `Cache-Control: no-store`. Disabling a user
revokes their keys. Created and revoked keys are audited (`api_key.created`, `api_key.revoked`).

An API key authenticates **only** routes marked `@ApiKeyAuth()`; on every other route `Authorization: Bearer occ_…`
is ignored (an admin route answers `401` as without a session), and an admin session never satisfies an
`@ApiKeyAuth()` route.

```ts
import { ApiKeyAuth, CurrentApiKey, CurrentUser, type RequestApiKey, type RequestUser } from '@opencloudcms/oauth2';

@ApiKeyAuth()
@Controller('api/mcp')
export class McpController {
  @Post()
  handle(@CurrentUser() user: RequestUser, @CurrentApiKey() key: RequestApiKey) { /* key.id, .allowPublish, .allowDelete */ }
}
```

On an `@ApiKeyAuth()` route the guard reads `Authorization: Bearer <token>` only (no cookies). The key must be live
(not revoked, not expired) and its user active; `request.user.permissions` is the user's current permissions narrowed
to the key's (`null` = all of the user's), recomputed on each request, and `@RequirePermission` is checked against them.
A key restricted to some permissions never carries `isSuperAdmin`. Every failure answers the same
`401 unauthenticated`. A request without `Origin` is accepted; a present `Origin` other than the public URL's answers
`403 origin_mismatch` (DNS-rebinding guard). `lastUsedAt` is updated at most once a minute.

## Known limits

- The in-memory rate limiter (also used for OTP limits) is correct for a single instance only.
- Behind a proxy, set `trust proxy` (see [Running behind a reverse proxy](#running-behind-a-reverse-proxy)), or all
  users share one per-IP rate-limit bucket.
- The per-identifier OTP limit (`otp.perIdentifierPerHour`, default 5 per hour) is keyed by the identifier, not by who
  asks: a stranger who knows a customer's phone number or email can use up that budget and delay the customer's code
  sign-in (and password reset) for up to an hour. Password sign-in is not affected. Raise the limit, or add your own
  abuse checks (CAPTCHA, per-device limits) in front of the sign-in page, if that matters for your shop.
- Signing keys are not rotated automatically.
- The BFFs assume the admin UI, the site and the API share one origin.
- No SMS or email delivery ships with the package: bring your own `OtpSender`s.
