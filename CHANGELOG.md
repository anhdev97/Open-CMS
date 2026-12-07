# Changelog

## Unreleased

### Added

- **Customers page** in the admin (list, search, filters, detail sheet with enable/disable and session revocation),
  backed by the new customer endpoints.
- **Personal API keys** (Account > API keys, and per user in Settings > Users for admins): `occ_…` bearer tokens scoped
  to a subset of the user's permissions, with optional expiry, *allow publish* and *allow delete*; revocable, shown once.
  Requires the new oauth2 migration (`opencloudcms migrate:up`).
- **Agent tool layer in `@opencloudcms/core`**: permission-aware tools for overview, content types (plan/apply with a
  plan hash), blocks, taxonomies, entries, pages and customers, plus the agent guide (`AgentToolRegistry`).
- **`@opencloudcms/mcp`**: MCP server (Streamable HTTP at `POST /api/mcp`, API key required) exposing the agent tools,
  the `opencloudcms://guide` resource and a `build_site` prompt. Opt in with `McpModule.forRoot()`.
- **`opencloudcms init` optional features**: `--mcp` / `--no-mcp` and `--yes`. In a terminal, `init` asks whether to
  enable the AI agent server (MCP); without a terminal or with `--yes` the default (off) is used. Choosing it adds
  `@opencloudcms/mcp`, `McpModule.forRoot()` and `.mcp.json.example`. Every new project now gets an `AGENTS.md`.
  Ctrl+C at the prompt exits with code 130 and writes nothing.

## 0.1.0

### Breaking changes

- **Slug fields without a pattern now hold the entry id and are read-only.** A `slug` field with no `pattern` (and no
  legacy `from`) stores the entry's `documentId`; writing any other value returns 422 `slug_readonly`, and create or
  import scripts that sent their own slugs for such fields are refused. To keep editable slugs, add a `pattern` to the
  field (e.g. `pattern: '{name}'`); editors can then type a custom value or use "Regenerate". Existing stored slugs are
  not rewritten, and saving other fields still works.

- **`@opencloudcms/client` is a peer dependency of `@opencloudcms/core`.** The `@opencloudcms/core/blocks` runtime
  (page action triggers, the `Form` element) uses the app's single copy of the storefront SDK, so the website must
  list `@opencloudcms/client` in its own `dependencies` (same version as `@opencloudcms/core`). `opencloudcms init`
  and `examples/my-store` already do.

### Upgrade notes

- **Database:** run the core migration `0010_page_access` (adds the page `access` field): `opencloudcms migrate:up`
  (run by `start`), or set `autoMigrate: true`. Until it runs the app refuses to start.
- **Website:** add `@opencloudcms/client` to the website's dependencies and wrap the site layout in
  `<OpenCloudCmsProvider>` (e.g. an `app/providers.tsx` with `'use client'` and
  `<OpenCloudCmsProvider signInPath="/account/login">{children}</OpenCloudCmsProvider>`). Without the Provider,
  buttons and forms with a `run` action are inert (a console warning names the action).
- **Cross-origin storefronts:** in cookie mode the SDK sends `credentials: 'same-origin'` to its own origin and
  `credentials: 'omit'` when `baseUrl` is another origin (never `'include'`); a storefront on another origin than the
  CMS uses bearer mode (`createClient({ auth: 'bearer', getAccessToken })`).
- **Page lists:** without a customer session, `GET /api/content/opencloudcmsPage` refuses `filter[…]` / `sort` keys
  other than `documentId`, `locale`, `status`, `path`, `kind`, `access`, `createdAt`, `updatedAt`, `publishedAt` with
  `422 invalid_query` (they could reveal a `customer` page's title).
- **examples/my-store:** on an existing database run `opencloudcms migrate:up` (migrations `0010_page_access` and
  `add_contact_message_and_order_request_id`), then `pnpm seed:pages -- --force` to place the page action buttons,
  the Form element, the header account block and the `/account/welcome` CMS page.

### Added

- **Page actions** (spec 2026-11-30, `docs/superpowers/specs/2026-11-30-page-actions-design.md`). Developers define
  actions in code and admins attach them to buttons and forms in the page builder. Server half: `defineAction(name, {
  label, params, input, requireCustomer, previewSafe, rateLimit, run })` from `@opencloudcms/core`, registered with
  `OpenCloudCmsModule.forRoot({ actions })`, run by `POST /api/actions/:name` (`{ id, params, input, page }` →
  `{ ok: true, result }`; `404 unknown_action`, `401 unauthenticated` with `signIn`, `422 validation_failed` with
  issues on `['params', …]` / `['input', …]`, `429 rate_limited`, `500 action_failed` without the message; result
  ≤ 64 KB) and described by the public `GET /api/actions/manifest`. Params (`p.text`, `p.number`, `p.boolean`,
  `p.select`, `p.entryRef`, `p.overlay`, `p.url`) are re-validated on every call and unknown keys are refused;
  `ActionError(code, message, issues?)` answers 422; `ctx` has `customer`, `locale`, `ip`, `userAgent`, `db`,
  `entries`, `private` (writes on behalf of the customer, reads not owner-scoped), `page` and `requestId` (the
  runner's idempotency id). `/api/actions/**` is in the customer CORS scope, so apps call the same actions with a
  bearer token. Builder: `ButtonAction` gains `{ type: 'run', name, params }` on Button / Image / Box / Card and
  `b.action()` fields (params from the manifest, "Current entry" stores `'@entry'`, valid on detail templates and
  blocks bound to that type); the new `Form` element (`action`, `resetOnSuccess`) submits the controls inside it by
  name with a `submit` Button; publishing checks actions (`422 unknown_action`, `422 invalid_action_params`); on the
  editor canvas triggers are inert ("Runs <label>"), in a draft preview only `previewSafe` actions run. Client half in
  `@opencloudcms/client`: one `ActionRunner` (auth gate to `signInPath`, pending state that ignores double
  clicks/submits, field errors, toasts, `opencloudcms:action` DOM events), `defineActionClient(name, { beforeRun,
  onSuccess, onError })` mounted with `<OpenCloudCmsProvider actions>`, `useAction(name)` for custom components and a
  `ui` adapter to theme confirm / toast / navigation. Built-in actions `sign-in`, `sign-out`, `navigate-back`.
- **Page Access and page hooks.** Pages and detail templates have an Access setting (`access`: `public`, or `customer`
  = "Requires sign-in"; `422 base_page_access` on a base page): the public by-path API answers `{ access: 'customer' }`
  without content to visitors without a customer session (`no-store`, `Vary: Cookie, Authorization`) and the website
  sends them to sign-in with `returnTo`. `createCmsPage({ pageHooks: definePageHooks({ beforeRender }) })` runs server
  code before every published render (after Access and the detail entry): return `{ notFound: true }` or
  `{ redirect }`.
- **my-store page actions demo.** `src/actions`: `place-order` (product detail "Buy now" / "Mua ngay" button in
  ProductTabs, product bound from the page; signed out → sign-in and back; the client half confirms, then opens
  `/account/orders/<code>`; prices from the published product through the checkout's `priceOrder`; idempotent on the
  request id, stored in a new unique private order field `requestId`) and `contact-submit` (the ContactModal form is
  now a Form element; stores a private `contactMessage` entry; per-IP rate limit). The product detail page answers
  404 for a product with `active: false` (a page hook), and `/account/welcome` is a CMS page set to "Requires
  sign-in". Run `opencloudcms migrate:up` (migration `add_contact_message_and_order_request_id`) and `pnpm seed:pages
  -- --force` on an existing database.

- **my-store and `opencloudcms init` on the storefront SDK (`@opencloudcms/client`).** New projects get
  `tsconfig.json` `paths` `@/*` → `./src/*` (app files import `@/blocks`, `@/locales`, `@/theme`), an
  `app/providers.tsx` (`'use client'`, `<OpenCloudCmsProvider signInPath="/account/login">`) wrapping the site layout,
  and a `tsconfig.server.json` that excludes the browser-only `src/actions/*.client.ts` and `src/actions/client.ts`.
  my-store does the same: its account, login and order pages use `useCustomer`, `useSignIn`, `useSignOut`,
  `useClient().auth` / `.account` / `.request`, `errorMessage` and `utils`, and the quick order reads products
  through the generated `cms`; `app/(site)/account/client.ts` is gone. `/account/login` opened without `uid` now
  redirects on the server to `/api/customer/auth/login?returnTo=…` (the `returnTo` query, through `safeReturnTo`,
  default `/`). The store header has a sign-in entry: the code block `HeaderAccount` ("Header account" / "Tài khoản
  (đầu trang)") in a new `StoreHeader` slot, showing a sign-in button that returns to the current page, or the
  customer's name (linking to `/account`) and a sign-out button; `pnpm seed:pages -- --force` places it on an
  existing database. New script `pnpm --filter my-store typecheck:next` (Next route types + `tsc -p tsconfig.json`).
- **Storefront customers: sign-in, multi-client OAuth2, admin-managed sign-in methods and CORS** (spec 2026-11-30).
  With `auth.storefront.enabled`, the embedded OAuth2/OIDC server serves customer clients next to the admin one, each
  in its own account realm (`auth_customers`, migration `oauth2_0004_customers`): `opencloudcms-storefront` (the
  site's BFF, `/api/customer/auth/login|callback|me|logout`, cookie `oc_customer`), `opencloudcms-storefront-mobile`
  (PKCE, redirect URIs from `storefront.mobile.redirectUris`) and `opencloudcms-storefront-web` (PKCE, redirect URIs
  from the CORS origins). Customers sign in with a phone number (E.164, default region `VN`) or email, by one-time
  code or password; the first code sign-in creates the account. OTP is two pluggable parts, `otp.generator`
  (`RandomOtpGenerator` by default, `FixedOtpGenerator` for development) and `otp.senders` per channel
  (`ConsoleOtpSender` for development); production refuses to boot with the fake ones. `@CustomerAuth()` /
  `@CurrentCustomer()` protect project routes (cookie or bearer; an admin session never passes, and a customer
  credential never passes an admin route). Account routes (`/api/customer/account`: name, password set/change,
  identifiers) and password reset (`/api/customer/auth/password-reset`). New admin pages Settings > Customer sign-in
  (kinds and methods, with the number of customers left without a sign-in before saving) and Settings > CORS origins
  (content and/or customer scope, redirect URIs; applied without restart), and the customers API
  (`/api/admin/customers`). New permissions `customers.read`, `customers.manage`, `settings.customer-auth`,
  `settings.cors` (Super Admin has them; give them to other groups as needed). Customer auth hooks
  (`defineAuthHooks`: `beforeSignUp`, `afterSignUp`, `afterSignIn`, `afterSignOut`, `afterPasswordChange`) are passed
  as `authHooks`. See "Customer sign-in" in `packages/oauth2/README.md`.
- **Entry hooks: `afterCreate`, `afterUpdate`, `beforeTransition` / `afterTransition` and `ctx.actor`.** `after*`
  run after commit with the stored draft; transition hooks cover review `submit`, `withdraw`, `reject`; every hook
  gets `ctx.actor` (`admin`, `customer` or `system`). `PrivateEntriesService` calls take `{ customer: { id } }` to
  act on a customer's behalf.
- **my-store: customer sign-in, orders and account pages.** `/account/login` (only the methods the admin enabled),
  `/account` (profile, quick order, orders, set/change password, sign out) and `/account/orders/<code>`; a
  `StoreModule` with `POST /api/store/orders` (prices from the published products, server-generated `code`, written
  through `PrivateEntriesService` with the customer) and `GET /api/store/orders[/:code]` (own orders only); `order`
  gets a readOnly, indexed `customerId` (migration `20261201000605_add_order_customer_id`); `order.hooks.ts`
  (`afterCreate`) and `auth.hooks.ts`. Development only: the example enables the storefront with the fixed code
  `123456` printed in the server log, and leaves it off under `NODE_ENV=production` until real senders are plugged in.

- **Collection lists, slug patterns and entry detail pages** (spec 2026-11-27). A `CollectionList` element puts a
  repeating list inside a block (the rest renders once): in the Block builder's "Data" category, with its content type,
  filters, sort, limit, layout, empty text, page-editor options and a "List with heading" template. Slug fields hold
  the entry id or, with a `pattern` (`{name}`, `{name}-{id6}`…), an accent-free generated slug, unique per type and
  locale (`slug_taken`), editable in the entry form with "Regenerate". Content types can opt into a detail page
  (`detailPage`, the "Detail page" section of the content type page) rendered from one template page per type ("New
  detail template" in Pages, "Preview entry" in the page editor); `entryUrl` links use it when a block has no
  `urlPattern`, and the page editor warns when a page's path hides a detail URL. my-store: `product` has
  `/products/{slug}` and a template instead of one seeded page per product (`seed:pages -- --force` deletes the old
  ones), `ProductStrip` drops its `urlPattern`, and a `question` type with the `Questions` block is on the home page
  (migration `20261127090000_create_content_type_question`).

### Security

- Next.js raised to `^16.4.6` (core, my-store and the `opencloudcms init` scaffold) for the 16.4.4 and earlier advisories (cache leaks across root params, image-optimizer SVG bypass).
- `sharp` raised to `^0.35.5` (libvips, libheif and librsvg CVEs); vitest raised to `^4.1.12` (tinypool prototype-pollution RCE in the test runner).
- pnpm overrides pin patched transitive versions: `body-parser ^2.4.0`, `multer ^2.5.0`, `qs ^6.16.1`, `fast-xml-parser ^5.12.0`, `uuid ^11.1.1`.
- Known remaining: `zod` 3.x (GHSA-mrhx-c7xc-m3w5, memory exhaustion on oversized constrained collections) has no 3.x fix; it needs the zod 4 migration.

### Fixed

- **Ejected blocks with page actions stay inert in the editor.** "Export as TSX" (block eject) now wraps the render
  of a block that has a `run` action or a `Form` in `ui.ActionScope mode="editor"` on the editor canvas, as the
  composed renderer does (new export `ui.ActionScope` from `@opencloudcms/core/blocks`).

- **Private files on S3/GCS can use their own bucket.** `assets.s3.privateBucket` / `assets.gcs.privateBucket`
  (optional) receive every private file (`put`, `get` and `delete` with `visibility: 'private'`). Without it private
  files share the media bucket under `private/`, and the provider sets no ACL: a bucket that serves public reads must
  deny them on `private/*` (see "Private files" in the core README).
- **Publishing a base page takes the default-base lock** (the one `setDefault`, unpublish and delete take), so
  copying the draft's `isDefault` cannot interleave with a default change. The lock is taken by the new entry hook
  `inPublishTransaction(documentId, ctx)`, which runs inside the publish transaction (`ctx.db`) before the published
  rows are written. `base?id=default` picks the most recently updated default row should two ever be marked.
- `by-path` filters `kind = 'page'` in the query instead of after taking one row, so a base row can never take
  the page's place. Rolling back `0008_private_assets` deletes the private asset rows first (their stored objects
  are left in private storage), so a rollback never lists private files as public assets.
- **Publishing no longer changes the draft's `updatedAt`.** Only its `publishedAt` moves (`hasUnpublishedChanges`
  stays `updatedAt > publishedAt`), so a save sent with the `If-Match` the editor saw before Publish succeeds
  instead of answering 409 `stale_draft`. The page editor also re-reads the draft version after publishing.
- **Rich text of pages is sanitized.** The website rendered `b.richText` HTML through a Puck Suspense fallback
  that wrote the stored HTML as is (event handlers, `javascript:` links). Rich text is now normalized with the
  editor's schema (`normalizeRichText`, `@tiptap/*` `3.35.0` pinned): on save by the server (`blockManifest` now lists
  each block's `richText` paths; projects passing `blockManifest(blocks)` get them without changes), when content is read
  (`readPageContent`), and rendered in place on the website (`richTextFieldTransforms`).
- A value that breaks a `unique` field on save or publish answers 409 `unique_violation` (with the field in
  `issues`) instead of a 500.
- **Core link buttons drop unsafe URLs.** The links of `Button`, `ButtonGroup`, `Card`, `Hero` and `CallToAction` go
  through `safeHref` (also exported as `ui.safeHref`): only `http(s):`, `mailto:`, `tel:`, root-relative paths, `#…`
  and `?…` stay links; anything else (`javascript:`, `data:`, `//host`, `/\host`) renders as plain text. Tab, CR
  and LF are removed before the check (browsers ignore them, so `/<TAB>/evil.com` is `//evil.com`).
- **Dev server shutdown on Ctrl+C.** Nest could hang on HTTP `server.close()` (HMR keep-alive) or
  `next.close()` when Turbopack/PostCSS workers died from the process-group SIGINT. `@opencloudcms/core`
  now drops open connections before dispose, times out Web UI close + `db.destroy()`, SIGKILLs remaining
  child processes, installs a hard exit deadline (~4s) on SIGINT/SIGTERM, and scaffold/`main.ts` use
  `enableShutdownHooks(['SIGINT', 'SIGTERM'], { useProcessExit: true })`.

### Breaking changes

- **`StorageProvider` gains `get(key, visibility?)`, and `put`/`delete` take an optional `visibility`**
  (`'public'` default, `'private'` for private files). Custom providers must implement `get`. The local provider
  stores private files in `assets.local.privateRoot` (default: `private-assets` next to `assets.local.root`; the two
  may not contain each other, symlinks included). **The local `/media` middleware now answers 404 for any path with
  a `private` or `private-assets` segment**: public files uploaded earlier into a media folder whose slug is
  `private` (key `private/…`) are no longer served there; upload them again (moving a file does not change its key;
  new uploads into such a folder get the key segment `private-folder`).

- **CORS preflight answers 404 for every `/api/content/<segment>` that is not served publicly.** Only public content
  types and the asset lookup `/api/content/assets` get CORS headers and a 204 preflight; an `OPTIONS` request for an
  unknown or private type **or for a custom route you mounted under `/api/content/<custom>`** now answers 404
  (`not_found`, no CORS headers), the same as a `GET` of an unknown type, so a private type cannot be told from a
  missing one. Move custom cross-origin routes out of `/api/content`.
- **A custom `ContentFetcher` that can read private entries must implement `privateApiIds()`**
  (`() => Promise<ReadonlySet<string>>`, the apiIds of private types). `resolvePage` drops bindings to those types
  before fetching; a fetcher without it makes the resolver fail open, so a block bound to a private type would render
  its entries (for example with an admin or draft fetcher of your own). The built-in `adminFetcher` implements it;
  `publicFetcher` needs none (the public API answers 404 for private types).
- **The my-store `StoreHeader` is one row at every width** (it was stacked on mobile): its nav links are hidden on
  mobile, where the new ☰ button opens the `menu-mobile` drawer, and a Contact button opens the `lien-he` modal.
  `StoreHeader` and `StoreFooter` moved from the pages into the base page "Store" (`pnpm seed:pages -- --force`
  rewrites the seeded pages).

- **Publishing a page without a path answers 422 `path_required`** (was 400 with a validation issue on `path`):
  `path` is now required by the page hooks for `kind: 'page'` only, since base pages have none.

- **Core link buttons drop links they used to render.** Because of `safeHref` (see Fixed), existing page content
  whose `Button`, `ButtonGroup`, `Card`, `Hero` or `CallToAction` links are relative without a leading `/`
  (`contact`, `./x`, `../x`, `www.example.com`) or use a scheme outside `http(s):`, `mailto:`, `tel:` (`sms:`,
  `whatsapp:`, `ftp:`, app deep links, …) now renders as plain text instead of a link. Edit those links to a
  root-relative path (`/contact`) or a full `https://` URL.
- **The content type API id `assets` is reserved** (the public asset lookup `GET /api/content/assets?ids=`). A project
  that has a content type with `apiId: 'assets'` no longer loads (`apiId "assets" is reserved by OpenCloudCMS`): rename
  its `apiId` (and migrate its tables) before upgrading.
- **`opencloudcms init` no longer writes a static home page.** `app/(site)/page.tsx` is replaced by the page-builder
  catch-all `app/(site)/[[...path]]/page.tsx`, which shows a welcome page at `/` until a page is published there.
  Existing projects keep their files; to adopt the page builder, copy from a fresh `opencloudcms init`:
  `src/blocks/`, `app/(site)/[[...path]]/page.tsx`, `app/(site)/%5F_opencloudcms/`, `app/(admin)/admin/AdminWithBlocks.tsx`
  (and make `[[...slug]]/page.tsx` re-export it), the `@source` lines of `app/globals.css`, `"jsx": "react-jsx"` in
  `tsconfig.server.json` and `pages: { blocks: blockManifest(blocks) }` in `src/app.module.ts`; then delete your
  `app/(site)/page.tsx` (a file route at `/` would hide the page built for `/`).
- **The content type API id `opencloudcmsPage` is reserved** for the core page content type (tables
  `ct_opencloudcms_page`, `ct_opencloudcms_page_l10n`, created by a core migration). A project content type cannot
  use it.
- **The project and npm packages are renamed to OpenCloudCMS and `@opencloudcms/*`.** Install
  `@opencloudcms/cli`, run the `opencloudcms` binary, use `opencloudcms.config.ts` / `.js`, rename environment
  variables to `OPENCLOUDCMS_*`, and update imports to the new package scope. No compatibility aliases are
  provided. Existing `opencms_*` SQL identifiers are intentionally unchanged to preserve deployed databases.
- **Roles became permission groups.** Migration `oauth2_0003_groups` (applied by `opencloudcms migrate:up`, run by
  `start`, or `autoMigrate`) renames the tables `auth_roles` → `auth_groups` and `auth_user_roles` →
  `auth_user_groups` (column `role_id` → `group_id`); the `super_admin` role becomes the system group
  `super-admin` and every existing user keeps it. Queries that read those tables directly must be updated.
- **`@RequireRole` is removed.** Use `@RequirePermission(...permissions)` from `@opencloudcms/oauth2` with the
  permission the route needs (`content.*`, `settings.*`); missing → 403 `forbidden`. `RequestUser` /
  `GET /api/auth/me` gain `groups`, `permissions` and `isSuperAdmin`. Every `/api/admin/**` route now checks a
  permission instead of "any signed-in user is super admin".
- **Users need groups.** `POST /api/admin/users` requires `groupIds` (at least one group id; unknown → 422);
  `PATCH /api/admin/users/:id` accepts `groupIds`. Users who are not Super Admins cannot grant permissions they
  lack nor modify a Super Admin user (403 `forbidden`).

- **Locale codes are region codes.** Supported: `en-US`, `vi-VN`, `fr-FR`, `id-ID` (`en-US` is the default and the
  fallback). Short codes such as `en` / `vi` are rejected when the config is resolved (the error lists the supported
  codes), and so are an empty or duplicated `locales` and a `defaultLocale` outside `locales`. Fix the config:
  move `defaultLocale` / `locales` into `src/locales.ts` (`export default defineLocales({ defaultLocale: 'en-US',
  locales: ['en-US', 'vi-VN'] })`) and spread it in `opencloudcms.config.ts` (`...locales`), or keep them inline with
  the new codes. Existing content is converted by the core migration `0002_region_locales`, applied by
  `opencloudcms migrate:up` (run by `start`) or `autoMigrate`; it rewrites
  `locale` in every `*_l10n` table (`en`→`en-US`, `vi`→`vi-VN`, `fr`→`fr-FR`, `id`→`id-ID`); a row whose new
  code would collide with an existing `(entry_id, locale)` is left as is and logged. API clients must send the
  new codes (`?locale=vi-VN&fallback=en-US`); a locale that is not enabled answers 400 `locale_not_enabled`.

- **The admin is Next App Router modules, not a Vite SPA.** One Next app in your project serves the admin
  (`/admin`) and your website (`/`) from inside the Nest process. Removed: `OPENCLOUDCMS_ADMIN_DEV`, the
  `admin.enabled` / `admin.distDir` options (use `web: { enabled, dir, dev }`; `admin.enabled: false`
  becomes `web.enabled: false`), `dist/admin` as a served SPA, and the `vite`, `@vitejs/plugin-react`,
  `@tailwindcss/vite`, `react-router` dependencies. `next ^16`, `react ^19`, `react-dom ^19` are optional
  peer dependencies of `@opencloudcms/core`. Production requires `NODE_ENV=production`, `OPENCLOUDCMS_PUBLIC_URL` and
  `build` before `start`; `.next/cache` is local, so run a single instance.
  Migrating a project created by an earlier `opencloudcms init`: run `opencloudcms init` into a new directory and copy
  `app/`, `next.config.ts`, `postcss.config.mjs`, `tsconfig.json`, `tsconfig.server.json` and the
  `package.json` scripts/dependencies (`dev`, `build`, `start`; `next`, `react`, `react-dom`, `cross-env`,
  `tailwindcss`, `@tailwindcss/postcss`, `postcss`, `@types/react`, `@types/react-dom`); add `.next/` to
  `.gitignore`; point `web.dir` at the project root if the process does not start there.

- **Request bodies are parsed only for backend paths** (`/api`, `/oauth2/interaction`). Nest controllers you add
  outside `/api` (e.g. `POST /webhooks/x`) get `req.body === undefined`: mount them under `/api`, or apply your
  own body parser to your own paths (the app is still created with `bodyParser: false`).

- **`adminToken` option and `OPENCLOUDCMS_ADMIN_TOKEN` are removed.** `/api/admin/*` is now protected by the
  session of a signed-in user (`@opencloudcms/oauth2`). Remove the option and the variable; create the first
  super_admin at `/admin` (or seed it with `OPENCLOUDCMS_ADMIN_EMAIL` / `OPENCLOUDCMS_ADMIN_PASSWORD`).
- **CORS for the admin API is removed.** The admin UI is served by the same origin, so `/api/admin/**` no
  longer sends CORS headers. To let a storefront on another origin read the delivery API, list its exact
  origin in `OpenCloudCmsModule.forRoot({ cors: { origins: [...] } })`; this applies to `GET`/`HEAD`/`OPTIONS` on
  `/api/content/**` only, without credentials.
- **`/api/**` error format.** Every failure now answers `{ "error": { "code": string, "message": string, "issues"?: unknown[] } }`
  (`issues` carries per-item details such as schema validation errors). Clients that read the old
  NestJS body (`statusCode`/`message`/`error`) must be updated.
- **`OPENCLOUDCMS_INTERNAL_URL` (and the `internalUrl` auth setting) is removed.** The BFF always calls its own
  provider at `http://127.0.0.1:${PORT ?? 4000}`. `OPENCLOUDCMS_PUBLIC_URL` is optional outside production
  (default `http://localhost:${PORT ?? 4000}`) and required when `NODE_ENV=production`. The default `PORT`
  is 4000 everywhere.
- Host apps must create the Nest app with `{ bodyParser: false }`; `@opencloudcms/core` parses request bodies
  itself (oidc-provider needs the raw `/oauth2` requests).
- **Asset API responses are camelCase.** `/api/admin/assets` rows now use `mimeType`, `storageKey`, `createdAt`,
  `variants`, … instead of the raw snake_case columns (`mime_type`, `created_at`); `GET /api/admin/assets` also
  returns `meta.uploadEnabled` (true when `assets` is configured). Clients reading the old fields must be updated.

### Added

- **Builder components** (spec 2026-11-26). New Block Builder elements, validated strictly on save (unknown props are
  issues on these elements only): `Dropdown` (`openOn`, `placement`, responsive `display: popover | inline`,
  `triggerVariant`, `chevron`; bindable `label`, `href`; no Dropdown inside a Dropdown), `Tooltip` (one target;
  `side`; `text` ≤ 200), `Accordion` (1–30 `AccordionItem`; `single`, `defaultOpen`), `Tabs` (1–12 `TabPanel`;
  `variant`, `align`), `Carousel` (1–20 slides; responsive `perView` 1–6, `gap`, `arrows`, `dots`, `loop`,
  `autoplay` off or 3–10 s), `Icon` (`ICON_NAMES`, 70 lucide icons, in `@opencloudcms/schema`; `size`; `label`), and
  the form controls `Input`, `Textarea`, `Select`, `Combobox`, `Radio`, `Checkbox`, `Switch` (`name`, `options`,
  `required`, `disabled`, defaults; bindable `label`, `placeholder`, `help`). **Form controls are UI only: nothing
  submits yet.** Button gains `icon`, `iconPosition`, `iconOnly`; `style.hover` (`background`, `color`,
  `borderColor`) on Box, Card and Button; Image, Box and Card become links (bound `href`, e.g. `entryUrl`) or action
  buttons (`action`), with `ariaLabel` on Box/Card; collection `layout.kind: 'carousel'` (page-editor values
  `carousel-<n>`). Everything renders on the server with all content in the HTML (CSS hover/focus menus, native
  `<details>`, scroll-snap carousels, native `<select>` for the Combobox); `@opencloudcms/core/blocks/client` adds
  the runtimes `Dropdown`, `Tabs`, `Carousel`, `Combobox`, `AccordionSingle` and `closeAllDropdowns`. Keyboard, touch
  and ARIA roles per pattern; the carousel has a Pause button when autoplaying. Printer and Export as TSX support
  every element (`ui.Icon`, `ui.Tooltip`, `ui.Accordion`, `ui.Dropdown`, `ui.Tabs`, `ui.Carousel`, the form
  controls). Blocks without the new elements render byte-identically.
- **Block Builder:** "Interactive" and "Form" palette categories, "Add item" / "Add tab" on Accordion and Tabs, the
  field kinds options list, icon picker and field name, an "On hover" style section with a "Show hover" preview, and
  canvas visibility for hidden parts (selected dropdown panel or tooltip, selected tab, open accordion items,
  side-by-side slides). A **Templates** palette section inserts a two-level nav menu, a mobile nav, an FAQ, product
  tabs, a banner carousel and a contact form layout (placeholder copy in en-US, vi-VN, fr-FR, id-ID). **Palette
  search** in the Block Builder palette and the Page builder block list (case- and accent-insensitive; Enter inserts
  the first match; `/` or Ctrl/Cmd+K focuses it; Esc clears it). A collection block can pick the Carousel layout.
- **examples/my-store:** `StoreHeader` has a logo (`/files/store-logo.svg`, placeholder) linking to `/` and a
  two-level menu (a "Shop" Dropdown: Tops / Trousers / Accessories, Áo / Quần / Phụ kiện in vi-VN) with hover colors;
  `MobileMenu` has the same menu inline; `ContactModal` has a contact form layout (name, email, phone, topic, message,
  newsletter, Send; it does not submit). New blocks `HomeBanner` (carousel), `Faq` (accordion), `ProductTabs` (tabs and
  a tooltip badge) and `ProductStrip` (carousel collection of clickable cards linking to `/products/<slug>`).
  `seed:pages` adds them to `/`, `/shop`, the category pages `/shop/ao`, `/shop/quan`, `/shop/phu-kien` and a page per
  product at `/products/<slug>`; rerun with `-- --force` to update existing pages.

- **Base pages.** Rows of the page type with `kind: 'base'` (core migration `0007_page_kind`: `kind`, `is_default`,
  `layout`), edited in **Page builder > Pages > Base pages** with drafts, publish, versions, locales and permissions.
  A base page's content is one **layout block** (a composed block with `Region` elements, slot fields
  `region__<name>`, and one `PageContent`, field `pageContent`); publish checks: 422 `invalid_base_root`,
  `layout_block_misplaced`, `base_has_path`. A page's `layout` (`null | { baseId?: string | null; regions?:
  Record<string, 'default' | 'replace' | 'hide'> }`, absent `baseId` = the default base, `null` = none) chooses its
  frame; replaced regions are the page's root props `region__<name>`. `PUT /api/admin/pages/bases/default`,
  `GET /api/admin/pages/bases`, `GET /api/admin/pages/bases/:id/usage`, `GET /api/content/opencloudcmsPage/base`;
  409 `base_is_default`, `base_in_use`, `base_not_published`. The website composes the page with its base
  (`composeWithBase` from `@opencloudcms/core/blocks`); a missing base renders the page alone with one warning.
  `PagesService` is exported from `@opencloudcms/core` and `OpenCloudCmsModule`.
- **Overlays (modal / drawer) and button actions.** Block Builder elements `Overlay` (root only: `variant`, `side`,
  `size`, `closeOnBackdrop`, `showClose`, `labelledBy`), `Region`, `PageContent`, and an `anchorId` prop on elements.
  Overlay blocks get a page-builder `name` field and render as `<dialog data-ocms-overlay>`. A `Button` (composed, and
  the library `Button` / `ButtonGroup` items) takes `action: { type: 'overlay', op: 'open' | 'close' | 'toggle',
  target? } | { type: 'scroll', target }`; without one the output is unchanged. Printer and Export as TSX support all
  three elements and actions.
- **Client overlay API** `@opencloudcms/core/blocks/client` (`'use client'`, ESM and CJS): `openOverlay`,
  `closeOverlay`, `toggleOverlay`, `closeAllOverlays`, `isOverlayOpen`, `subscribeOverlays`, `useOverlay`,
  `<OverlayTrigger>`, `ActionButton`. The page renderer mounts `OverlayRouteWatcher` (closes overlays on navigation)
  only on pages with an overlay or an action button.
- **Private content types.** `private: true` on a content type and `readOnly: true` on fields (`@opencloudcms/schema`;
  no `review`, no localizable fields, not a `reference` target of a public type, switchable only while empty).
  `/api/content` answers 404 for them (preflight included), builders and reference expansion leave them out, entries
  are never published (409 `private_type`) and have no version history, and the admin API refuses `readOnly` writes
  (422 `read_only`). Server code uses the injectable **`PrivateEntriesService`** (`create`, `update`, `get`, `list`,
  `remove`; may write `readOnly` fields; file values `{ buffer, filename, contentType }` for asset fields).
  `GET /api/admin/content/:apiId/:documentId/files` lists an entry's private files.
- **Private files** (`@opencloudcms/assets`, core migration `0008_private_assets`: `assets.visibility`). Asset fields
  of private types store files outside the public media (`assets.local.privateRoot`; `private/` key prefix on
  S3/GCS), with no URL and absent from the media library. Upload `POST /api/admin/content/:apiId/assets` (type sniffed
  against `accept`, `maxBytes`), download `GET /api/admin/assets/:id/file` (`content.read`, attachment, `no-store`),
  5-minute signed link `POST /api/admin/assets/:id/link`. Unattached uploads are swept after 24 h; deleting the entry
  deletes its files. `AssetsService` gains `uploadPrivate(file, { ownerApiId, accept, uploadedBy? })`,
  `openPrivate(id)` → `{ asset, stream }` and **`deletePrivate(id: string, expected: { ownerDocumentId: string | null
  }): Promise<boolean>`**: it deletes the row only while the file is still owned as the caller saw it
  (`ownerDocumentId`, `null` = unattached), then the storage object (`StorageProvider.delete(key, 'private')`; a
  storage failure is logged and the object orphaned), and returns whether the row was deleted.
- **Admin: separate pages for content and content type setup.** Content list / detail / new / edit pages and content
  type list / detail / new / edit pages (content groups in a modal); private types show a lock, no publish, review,
  locale or version controls, disabled `readOnly` fields and a Download button for private files.
- **examples/my-store: base page, overlays and private orders.** `StoreFrame` (layout: `header`, page content,
  `footer`), `ContactModal` (`lien-he`, md modal) and `MobileMenu` (`menu-mobile`, small left drawer) blocks;
  `seed:pages` publishes the default base page "Store" and `/landing` (header replaced, footer hidden); a private
  `order` type (`code`, `orderStatus`, readOnly `items` and `total`, PDF `invoice`) and `pnpm seed:orders` (two
  orders with a generated placeholder PDF, through `PrivateEntriesService`). The smoke test (`scripts/smoke-init.mjs`)
  covers the base frame, region replace/hide, the overlays and the private type with a private invoice.

- **`opencloudcms init` writes `src/theme.ts`** (one palette: `surface`, `ink`, `accent`, `accent-ink`) and renders
  `<ThemeStyle theme={theme} />` in the `<head>` of `app/(site)/layout.tsx`, whose body uses
  `bg-(--ocms-color-surface) text-(--ocms-color-ink)`. **Existing projects:** add `src/theme.ts` (or save once in
  Page builder > Theme) and the `ThemeStyle` line to use `brand:<name>` colors on the website.
- **Style system for composed blocks.** Every `ComposedNode` takes an optional `style` (`NodeStyle`, validated with
  the block: 422 `invalid_block` with the path of a bad value): `padding` / `margin` (per side `t`/`r`/`b`/`l`),
  `width`, `maxWidth`, `height`, `minHeight`, `background`, `color`, `borderWidth`, `borderSides`, `borderColor`,
  `radius`, `hidden` and, inside `Columns`/`Grid`, `span` (1–12 or `'full'`).
  - **Breakpoints** `base` (mobile) / `md` (≥ 768px) / `lg` (≥ 1024px), mobile-first: a value is plain (`'4'`) or
    per breakpoint (`{ base: '4', md: '12' }`), and a missing breakpoint inherits the smaller one. `hidden` is
    `{ base?, md?, lg?: true }`.
  - **Values:** lengths are a spacing token (`0`–`24`), a number with `px`, `rem`, `em`, `%`, `vw` or `vh` (at most
    10000; negative only for margin) or `auto` (width, height, margin); colors are a semantic token (`primary`, `muted`,
    …), `brand:<name>` (a color of `src/theme.ts`, through `var(--ocms-color-<name>)`) or hex; `radius` is
    `none`/`sm`/`md`/`lg`/`xl`/`full` or px; `borderWidth` `0`/`1`/`2`/`4` or px. Values reach the page as `--ocms-*`
    CSS variables on literal classes (no class interpolation, no free CSS); a style value replaces the element's
    token class for the same property.
  - **New element props:** `Columns` `tracks` (per breakpoint, `<n>fr` / `auto` / length, rendered as
    `minmax(0,<n>fr)` so content cannot widen a column), `alignY`, `gapX`, `gapY`; `Stack` `justify`, `wrap` and
    per-breakpoint `direction` and `align`; `Image` `fit` (`cover`/`contain`) and per-breakpoint `aspect`.
  - **Legacy props migrate on the first edit** in the Block Builder: Box/Card `padding` becomes `style.padding` and
    Columns `count` becomes `tracks` (same rendering); files change only when saved, and blocks never edited keep
    rendering byte-identical classes.
  - **For ejected and hand-written TSX blocks:** `ui.styleProps(style, display?)` (`{ className, style }`),
    `ui.cssLength`, `ui.cssColor`, `ui.cssTracks`, `ui.resolveTracks` and `ui.layoutStyle`; every `ui` primitive takes
    `style`. **Export as TSX** prints each node's `style` (valid properties only) as a `style={…}` literal and the new
    props (responsive values as object literals), so the ejected block renders the same HTML.
  - **Library `Columns`:** a `tracks` field (column-width presets per breakpoint, up to 6) and slots 5–6; stored
    `columns` still renders as before.
- **Brand themes.** `src/theme.ts` exports `defineTheme({ colors, palettes, activePalette })` (from
  `@opencloudcms/schema`): named colors and switchable palettes of hex values. `<ThemeStyle theme={theme} palette? />`
  (from `@opencloudcms/core/blocks`, server-safe) writes the active palette as `--ocms-color-<name>` variables.
  `GET /api/admin/theme` (permission `content.read`; `{ theme, editable }`) and `PUT /api/admin/theme` (permission
  `settings.content-types`, dev only like the schema; 422 with `issues` for an invalid theme) read and rewrite the
  file; the admin edits it in **Page builder > Theme** (`/admin/settings/theme`).
- **Builder canvas:** a device toggle (Mobile 375 / Tablet 768 / Desktop 1280) in the Block Builder and page editor
  headers resizes the canvas and sets the breakpoint the style panel edits (inherited values shown muted, with a
  reset); a palette select previews the theme's palettes without saving. The style panel shows the sections of each
  element (Spacing box model, Size, Colors & border, Visibility, column span).
- **examples/my-store storefront:** the editorial store mockup rebuilt with Block Builder files only
  (`StoreHeader`, `StoreHero`, `SectionHead` with a slot, `FeaturedProducts`, `StoryBand`, `StoreFooter`) and `src/theme.ts` (palettes `olive`, `clay`,
  `night` of `surface`, `feature`, `ink`, `accent`, `accent-ink`, `line`); serif display type in `app/globals.css`,
  scoped to the website with `.ocms-site`. `seed:pages` publishes it at `/` (en-US + vi-VN) and takes `--force` to
  replace the content of pages that already exist. The sample products get photos uploaded to the media library
  (also added to existing sample products with `--force`).
- **Block Builder:** an `Image` may show a `multiple` asset field of the bound entry (its first asset).
- **Admin sidebar:** Pages and Blocks now sit together in a top-level **Page builder** group (Blocks moved out of Settings; URLs unchanged).
- **Block Builder** (Page builder > Blocks, `/admin/settings/blocks`, permission `settings.content-types`): build page
  blocks with drag and drop from design-system elements (`Box`, `Stack`, `Columns`, `Grid`, `Card`, `Slot`, `Heading`,
  `Text`, `Image`, `Button`, `Badge`, `Price`, `Date`, `Divider`, `Spacer`), bound to nothing, to one entry or to a
  list of entries of a content type, with manual fields, a live canvas with sample entries, and four admin languages.
  Saving writes files (dev only, like the Content Type Builder); the page editor can use a saved block at once,
  production needs a rebuild.
  - Each block is `src/blocks/<name>/<name>.block.ts` exporting `defineComposedBlock({ id, name, label, category,
    version, binding?, fields, tree })` (new in `@opencloudcms/core/blocks`, with `ComposedBlockError` and the
    `ComposedBlockSpec` type). The builder keeps `src/blocks/composed.ts` (`composedBlocks`, sorted by name) and never
    edits `src/blocks/index.ts`. **Existing projects:** create `src/blocks/composed.ts` (or let the first save create
    it) and add to `src/blocks/index.ts`:

    ```ts
    import { composedBlocks } from './composed';

    export default defineBlocks([...coreBlocks, ...composedBlocks /* , your blocks */]);
    ```
  - List blocks take a **fixed filter** (equality on indexed or unique fields), sort, limit, grid/list layout and
    an empty text; the fixed filter is enforced when the page is resolved and wins over the page editor's filter on
    the same field. `b.entries` gains `baseFilter`, `defaultSort`, `lockLimit` and `default` for hand-written blocks
    too; the page editor shows fixed filters read-only and hides the controls a block turns off.
  - API `/api/admin/blocks` (list with `source` and page `usage`, get, save, delete, `POST …/eject`). Errors:
    422 `invalid_block`, 422 `name_immutable`, 409 `block_name_taken`, 409 `block_in_use` (resend with
    `confirmBreaking: true`), 409 `not_composed`, 409 `composed_blocks_broken`. Breaking changes bump `version`.
    Saving a content type warns when a composed block uses a field it removes.
  - **Export as TSX** turns a composed block into an ordinary `.block.tsx` file. New public exports for hand-written
    blocks: the `ui` primitives (`ui.Box`, `ui.Stack`, `ui.Columns`, `ui.Grid`, `ui.Card`, `ui.Heading`, `ui.Text`,
    `ui.Image`, `ui.Button`, `ui.Badge`, `ui.Price`, `ui.DateText`, `ui.Divider`, `ui.Spacer`, `ui.layoutClass`,
    `ui.safeHref`) and `composedHelpers`; `CORE_BLOCK_NAMES`.
  - Public **`GET /api/content/assets?ids=`** (1–100 ids; `{ id, url, alt, width, height, mimeType }`): an `Image`
    bound to an asset field renders the asset (one lookup per page; `ContentFetcher.assets` in the built-in fetchers).
  - `ui.DateText` takes `timeZone` (default UTC; date-only values never shift).
  - `opencloudcms init` writes the empty `src/blocks/composed.ts` and spreads it in `src/blocks/index.ts`.
    `examples/my-store` adds an indexed `product.active` field (migration with a backfill to `true`), the composed
    blocks `ProductCard` and `ActiveProducts` (`active = true`, 4-column grid) and a seeded `/shop` page. The smoke
    test builds a project with a composed block and checks that the fixed filter holds against page data that asks
    for `active = false`.
  - Limits: filters are equality only on indexed or unique fields; production needs a rebuild to see a new or
    changed block; the shared renderer has no arbitrary logic (export as TSX for that).
- **Page builder and website preview.** Pages are built with drag and drop in the admin (**Pages**, `/admin/pages`,
  Puck `0.24.1` pinned) and stored in the core content type `opencloudcmsPage` (`title`, `path`, `seo`, `content`,
  localizable, draft/published/versions through `/api/admin/content/opencloudcmsPage/**`).
  - New subpath **`@opencloudcms/core/blocks`** (isomorphic; ESM for bundlers, CommonJS for Nest): `defineBlock`,
    `defineBlocks`, field builders `b.*`, `coreBlocks` (layout, basic, marketing, `EntryList`), `blockManifest`,
    `resolvePage`, `readPageContent` / `writePageContent`. `typesVersions` maps it for `moduleResolution: node`.
  - New subpath **`@opencloudcms/core/blocks/next`** (Next only, ESM): `createCmsPage` (catch-all renderer +
    `generateMetadata`), `createPreviewRoute`, `createPreviewExitRoute`, `PreviewBar`, `Welcome`.
  - `AdminApp` takes `blocks`; option `pages: { blocks }` (manifest) makes publish fail with 422 `unknown_block`
    for blocks the project no longer has (`force: true` overrides).
  - API: `GET /api/content/opencloudcmsPage/by-path` (published), `GET /api/admin/content/opencloudcmsPage/by-path`
    (draft, `no-store`), `GET /api/admin/pages/blocks-check`, `GET /api/admin/pages/shadowed` (paths served by a
    file route of `app/(site)`, warned about in the editor and the create dialog), `filter[documentId][in]` on list
    APIs, `If-Match` on `PATCH` updates (409 `stale_draft`; checked per page document, not per locale). Page `path` errors: 422 `invalid_path`, 422 `path_reserved`.
  - Website preview for signed-in admins (`/__opencloudcms/preview?page=&locale=`, Next draft mode, drafts of the
    page and of the entries its blocks show, `Cache-Control: private, no-store`). The admin CSP is unchanged.
  - `opencloudcms init` writes `src/blocks/` (with a commented example block), the catch-all renderer, the
    preview routes, the admin wrapper, `blockManifest` in `src/app.module.ts`, `jsx` in `tsconfig.server.json` and
    the Tailwind sources. `examples/my-store` adds a `ProductGrid` block and `pnpm seed:pages`.
- `@opencloudcms/assets`: local, S3, and GCS storage providers; multipart upload with WebP `thumb` / `medium` /
  `large` variants; register-by-URL unchanged when `assets` is omitted. Core migration `0004_assets_storage`
  adds `storage_key`, `provider`, and `variants` on `opencms_assets`. Configure via `OpenCloudCmsModule.forRoot({
  assets: { provider: 'local' | 's3' | 'gcs', … } })`.
- Admin **Assets** page at `/admin/assets` (table + nested folders, drag-and-drop move, bulk move/delete,
  upload when configured, edit alt); sidebar link for users with `content.read`. Migration
  `0005_asset_folders` adds `opencms_asset_folders` and `opencms_assets.folder_id`.
- Permission groups: seed groups Super Admin (`super-admin`, system), Contenter and Reviewer; Settings > Groups
  (`/api/admin/groups`, `/api/admin/permissions`); groups on Settings > Users; sidebar and pages follow the
  user's permissions.
- Review workflow for content types with `review: true` (Builder switch "Require review before publishing"):
  `POST …/submit`, `/withdraw`, `/reject { note }`, `/approve`; direct `/publish` for `content.publish` holders;
  `?workflow=in_review` filter, `GET /api/admin/workflow/pending-count`; Status column, review buttons and a
  pending-review tile in the admin. State lives in the core table `opencms_workflow`.
- Admin Settings (Users, Content types with a Groups tab, Languages) and a two-level sidebar that groups content
  types by `src/content-groups.ts` (`defineContentGroups`, `group` on a content type, `contentGroups` option).
  Localized `displayName` (`string` or `{ 'en-US': …, … }`).
- Admin UI in English, Tiếng Việt, Français and Bahasa Indonesia (vi/fr/id machine-translated, to be reviewed);
  per-user language (`PATCH /api/auth/me { locale }`).
- Website languages managed from Settings > Languages (`src/locales.ts`, `GET/PUT /api/admin/locales`).
- Public i18n helpers from `@opencloudcms/core` (server) and `@opencloudcms/core/admin` (client + hooks). In server
  components `@opencloudcms/core` resolves (`react-server` condition) to a NestJS-free module.
- `opencloudcms init` writes `src/locales.ts` (`en-US`), an empty `src/content-groups.ts` and `app/(site)/messages.ts`.

- Admin UI embedded in `@opencloudcms/core`, served at `/admin` by the same Nest process (Vite + React +
  Tailwind, built into `packages/core/dist/admin`). Content, Content Type Builder, users and account screens.
  `apps/admin` (Next.js) is removed. `OPENCLOUDCMS_ADMIN_DEV=1` serves it through Vite with HMR; `admin.enabled: false` turns it off.
- Authentication through `@opencloudcms/oauth2` wired into core: embedded OAuth2/OIDC provider, server-side
  sessions (`oc_session` cookie), first-run setup, user management, `AuthGuard` on `/api/**`.
- `opencloudcms init <dir>`: scaffolds a project (config, `src/main.ts`, `.env` with a random `OPENCLOUDCMS_SECRET`),
  installs dependencies, flags `--pm`, `--no-install`, `--db-url`, `--port`, `--link`.
- Every `opencloudcms` command loads the project's `.env`.
- `scripts/smoke-init.mjs`, run in CI: scaffolds a project, adds a `review: true` content type, boots it and walks
  setup, login, logout and the groups + review workflow (Contenter submits, Reviewer rejects then approves) over HTTP.
  It also publishes a page, checks that drafts stay private, walks the website preview (with and without a
  session) and the editor's CSP nonce.

### Fixed

- With the default dev URL (`http://localhost:<port>`) the BFF's discovery call reached the provider on
  `127.0.0.1`, so the provider's endpoints (and the browser's login redirect) pointed at `127.0.0.1`.
  The provider now takes the public host from the BFF's loopback requests (`X-Forwarded-Host`); other
  clients' forwarded headers are still ignored for http public URLs.
