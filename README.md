# OpenCloudCMS

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/svg/logo-horizontal-dark.svg">
  <img src="brand/svg/logo-horizontal-color.svg" alt="OpenCloudCMS" width="360">
</picture>

A storefront-first headless CMS on **NestJS + Next.js + PostgreSQL**, built around **schema-as-code**:
every content type is a TypeScript file in your repo, and each one gets **its own Postgres tables**.
Whether you add a content type from the CLI or from the admin UI, the same pipeline runs and writes three things:

- a **migration file** (Kysely, reviewable, reversible)
- **generated code** (TS types, Kysely table types, zod validators, registry)
- an updated **snapshot**, the diff baseline, so CI can detect drift

```
schema files ──► validate ──► diff with migrations/_snapshot.json ──► migrations/<stamp>_<name>.ts
 (CLI or UI)                   (match by stable ids)                 src/generated/*
                                                                     migrations/_snapshot.json
```

> Status: v0.1, early. The APIs will change. The packages are released to npm as `@opencloudcms/*`, all with the
> same version; changes and upgrade steps are in [`CHANGELOG.md`](CHANGELOG.md).

## Two layers

| Layer | What | Who owns it |
|---|---|---|
| **Core** (`packages/*`) | `@opencloudcms/schema`: DSL, field registry, physical mapping · `@opencloudcms/codegen`: diff engine, migration + code generator · `@opencloudcms/db`: system migrations, migrator · `@opencloudcms/core`: NestJS module (content engine, APIs, page builder, page actions) and the admin UI as Next App Router modules (`@opencloudcms/core/admin`), served at `/admin` by a Next app embedded in the Nest process · `@opencloudcms/oauth2`: admin and customer sign-in, users and groups · `@opencloudcms/assets`: upload and storage providers (local, S3, GCS) · `@opencloudcms/client`: storefront SDK · `@opencloudcms/mcp`: MCP server for AI agents over the admin permissions (`/api/mcp`, API-key auth) · `@opencloudcms/cli`: the `opencloudcms` command, incl. `opencloudcms init` | this repo, released to npm |
| **Implementation** (`examples/my-store`) | `src/content-types/**/*.schema.ts` (source of truth), `src/generated/*` (generated, never edit), `src/extensions/*` (your entry and auth hooks, never overwritten), `migrations/*` | your project |

## Quick start

You need Node 22+ (26 LTS recommended), pnpm 10+ or npm, and a Postgres database.

```bash
npx @opencloudcms/cli init my-cms --pm pnpm
cd my-cms
docker compose up -d                      # Postgres 16 with the database init configured (skip if you pass your own --db-url)
pnpm run dev                              # migrates, then serves on http://localhost:4000
```

`init` writes the project (config, `src/main.ts`, `.env` with a random `OPENCLOUDCMS_SECRET`, a
`docker-compose.yml` for Postgres), installs dependencies with the package manager that ran it (`npx` → npm,
`pnpm dlx` → pnpm; `--pm pnpm|npm|yarn` to choose, `--no-install` to skip) and never overwrites a non-empty
directory. Other options: `--db-url <url>` (written to `.env`), `--port <n>` (default 4000). Open <http://localhost:4000/admin>: on a fresh database it asks you to create the first
Super Admin. Open it at the public URL (`OPENCLOUDCMS_PUBLIC_URL`, default `http://localhost:4000`): another address such as `127.0.0.1` fails with `origin_mismatch`. One origin serves everything: UI `/admin`, API `/api`, auth `/oauth2`, delivery API `/api/content`.

Working on this monorepo instead (releasing to npm: see [RELEASING.md](RELEASING.md)):

```bash
pnpm install && pnpm build
docker compose up -d                      # Postgres 16 on :5432

cd examples/my-store
cp .env.example .env                      # then set OPENCLOUDCMS_SECRET, e.g. (32 random bytes):
                                          #   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
pnpm opencloudcms migrate:up                   # core system tables + project tables
pnpm dev                                  # http://localhost:4000/admin (website at /)

# editing the admin UI (packages/core/admin/src): in a second terminal
pnpm --filter @opencloudcms/core dev:admin     # tsc -w into packages/core/dist/admin; Next dev hot-reloads it
```

`dev:admin` does not copy `theme.css`, so on a fresh checkout run `pnpm --filter @opencloudcms/core build` once
before it.

Checks (CI runs all of them on Node 22 and 26; the smoke scripts need a Postgres admin URL in `TEST_DATABASE_URL`,
default `postgres://postgres:postgres@localhost:5432/postgres`):

```bash
pnpm test                                 # vitest, all packages and scripts
node scripts/smoke-init.mjs               # init --link a project, build, run it, walk the admin, builder and review flows
node scripts/smoke-registry.mjs           # pack the packages, publish them to a throwaway registry,
                                          # npx @opencloudcms/cli init from it, build, run, sign in
pnpm --filter my-store opencloudcms migrate:check   # schema, migrations and generated code in sync
```

### Architecture

One Next.js app lives in your project (`app/(admin)` for the admin, `app/(site)` for your website) and runs
inside the same NestJS process: Nest answers `/api/**` and `/oauth2/**`, and hands every other path to Next.
The admin is shipped by `@opencloudcms/core` as modules your `app/` re-exports; `/admin/**` gets a per-request CSP
nonce and `X-Robots-Tag: noindex`, `/` gets no CSP. Turn the Next side off with
`OpenCloudCmsModule.forRoot({ web: { enabled: false } })` (API-only).

### Production

```bash
pnpm build                                # tsc (Nest) + next build
NODE_ENV=production OPENCLOUDCMS_PUBLIC_URL=https://cms.example.com pnpm start
```

`NODE_ENV=production` and `OPENCLOUDCMS_PUBLIC_URL` are required, and `build` must run before `start`; without a
build, web routes answer 503. `.next/cache` lives on local disk, so run a single instance (several instances
need a shared `cacheHandler`).
See [`packages/core/README.md`](packages/core/README.md) for the module options.

## Defining a content type

```ts
// src/content-types/product/product.schema.ts
import { defineContentType, f } from '@opencloudcms/schema';

export default defineContentType({
  id: 'ct_product01',            // stable: never change it
  apiId: 'product',              // -> table ct_product, REST /api/content/product
  displayName: { 'en-US': 'Product', 'vi-VN': 'Sản phẩm' }, // or a plain string (= en-US)
  group: 'shop',                 // optional: sidebar group from src/content-groups.ts
  review: true,                  // optional: entries need a reviewer (content.publish) to be published
  fields: {
    name:   f.text({ id: 'fld_prod_name', required: true, localizable: true, indexed: true }),
    slug:   f.slug({ id: 'fld_prod_slug', required: true, unique: true, pattern: '{name}' }),
    price:  f.money({ id: 'fld_prod_price', currencyMode: 'market' }),
    images: f.asset({ id: 'fld_prod_images', multiple: true }),
    brand:  f.reference({ id: 'fld_prod_brand', target: 'brand', indexed: true }),
  },
});
```

The `id`s let the diff engine tell a **rename** from a drop + add: renaming `slug` to `handle` generates
`RENAME COLUMN` (plus index renames), not a new empty column.

Field kinds: `text longText richText slug email url number boolean date datetime json money asset reference taxonomy`.
Flags: `required` (checked at publish, so drafts can be incomplete), `localizable`, `indexed` (required for filtering/sorting), `unique`.
A `slug` without a `pattern` holds the entry id and is read-only; with one it is generated from the entry
([Collection lists and detail pages](#collection-lists-and-detail-pages)).

## Physical layout

```
ct_product                    id, document_id, status (draft|published), timestamps, shared fields
ct_product_l10n               entry_id, locale, status, localizable fields         PK (entry_id, locale)
ct_product__rel__images       entry_id, target_id, sort_order                      one per multiple relation
```

- Draft and published are separate rows. Publishing copies the draft (with translations and relations) into a fresh published row in one transaction and writes a version snapshot.
- `money` → `<name>_amount numeric(19,4)` + `<name>_currency char(3)`. `richText`/`json` → `jsonb`.
- `asset`/`taxonomy` → FK to system tables. `reference` → `<name>_document_id` (no FK, since it points at a document that has both draft and published rows).
- `unique` means unique per status (and per locale for localizable fields).

## Safe migrations

| Change | Generated SQL |
|---|---|
| add field / type | `ADD COLUMN` / `CREATE TABLE` (+ indexes) |
| rename field / type | `RENAME COLUMN` / `RENAME TABLE` + index renames |
| remove field / type | **archived**: renamed to `_del<stamp>_<name>`, data kept, `down()` restores it |
| widen (`varchar(100)→(255)`, `varchar→text`, `integer→numeric`, `date→timestamptz`) | `ALTER COLUMN … TYPE … USING` |
| toggle `indexed` / `unique` | `CREATE/DROP INDEX` |
| narrowing, kind change with a different layout, toggling `localizable` / `multiple` | **refused**, with a message telling you to add a new field and migrate data |

Every migration runs in a transaction. Kysely's migrator lock keeps concurrent instances from applying the same migration twice.
Core system migrations (`opencms_core_migrations`) always run before project migrations (`opencms_migrations`).
The API **refuses to start** while any migration is pending (unless `autoMigrate: true`).

## CLI

| Command | |
|---|---|
| `opencloudcms init <dir>` | scaffold a project ([Quick start](#quick-start)) |
| `opencloudcms content-type:add article -f title:text:required:localizable -f cover:asset -f related:reference(product)[]` | write a schema file + migration (`-n` display name, `--no-migration`) |
| `opencloudcms field:add product color:text(64):indexed` | add field(s) to a type (`--no-migration`) |
| `opencloudcms plan` | show the SQL the next migration would contain |
| `opencloudcms migrate:create [name]` | diff → migration + generated code + snapshot |
| `opencloudcms migrate:up` / `migrate:down [-s n]` / `migrate:status` | apply / revert / list |
| `opencloudcms migrate:check` | CI gate: fails on schema drift or stale generated code |
| `opencloudcms generate` | regenerate `src/generated` only |
| `opencloudcms dev` | watch schema files, create + apply migrations on change |

## Admin UI (Content Type Builder)

The admin is part of `@opencloudcms/core` and runs inside your project's Next app (no separate app to deploy) and requires a signed-in user
(see [`@opencloudcms/oauth2`](packages/oauth2/README.md)). With `schemaEditable: true` (the default outside production) the builder calls
`POST /api/admin/content-types`, which:

1. writes `src/content-types/<apiId>/<apiId>.schema.ts`
2. generates the migration and code (same pipeline as the CLI)
3. applies the migration and reloads the in-memory registry
4. on any failure, restores every file it touched (the DB migration rolled back in its transaction)

`POST /api/admin/content-types/plan` is a dry run that returns the summary, warnings and SQL.
The UI never runs DDL directly. Everything ends up as files you commit.
In production, set `schemaEditable: false`: schema changes go through git and `opencloudcms migrate:up` in the deploy pipeline.

## HTTP API

| | |
|---|---|
| `GET /api/content/:type?locale=vi-VN&fallback=en-US&filter[featured]=true&sort=name:asc&limit=20` | published entries (storefront) |
| `GET /api/content/:type/:documentId?locale=` | one published entry |
| `GET /api/content/opencloudcmsPage/by-path?path=/shop&locale=` · `…/base` · `…/detail-paths` · `GET /api/content/assets?ids=` | published pages, base pages and detail paths for the website renderer; public assets |
| `GET /api/auth/setup` · `POST /api/auth/setup` · `GET /api/auth/login` · `POST /api/auth/logout` · `GET/PATCH /api/auth/me` · `POST /api/auth/password` | admin first-run setup and session |
| `GET/POST /api/admin/content/:type` · `PATCH/DELETE /api/admin/content/:type/:id` | drafts |
| `POST /api/admin/content/:type/:id/publish` · `/unpublish` · `GET …/versions` | publishing |
| `POST /api/admin/content/:type/:id/submit` · `/withdraw` · `/reject` `{ note }` · `/approve` | review workflow (`review: true` types) |
| `GET /api/admin/content/:type?workflow=in_review` · `GET /api/admin/workflow/pending-count` | review queue |
| `GET/POST /api/admin/users` · `PATCH/DELETE …/:id` · `POST …/:id/password` | users (`groupIds` required on create) |
| `GET/POST /api/admin/groups` · `PATCH/DELETE …/:id` · `GET /api/admin/permissions` | permission groups |
| `GET/POST /api/admin/content-types` · `POST …/plan` · `DELETE …/:id` | schema builder |
| `GET/POST /api/admin/assets` · `POST …/upload` · `POST …/bulk` · `PATCH/DELETE …/:id` · `/api/admin/asset-folders` · `/api/admin/taxonomies[/:slug/terms]` | media library and taxonomies |
| `POST /api/admin/content/:type/assets` · `GET /api/admin/assets/:id/file` · `POST …/:id/link` | private files (upload into a private type's asset field, download, 5-minute signed link) |
| `GET /api/admin/pages/bases` · `PUT …/bases/default` · `GET …/bases/:id/usage` | base pages |
| `GET /api/admin/blocks` · `GET/PUT/DELETE …/:name` · `POST …/:name/eject` · `GET/PUT /api/admin/theme` | Block Builder files and the brand theme (`PUT` only with `schemaEditable`) |
| `GET /api/actions/manifest` · `POST /api/actions/:name` | page actions ([Page actions](#page-actions)) |
| `GET/PUT /api/admin/locales` | website languages (`src/locales.ts`; `PUT` only with `schemaEditable`) |
| `GET/PUT /api/admin/content-groups` | sidebar groups of content types (`src/content-groups.ts`; `PUT` only with `schemaEditable`) |
| `GET /api/admin/customers` · `PATCH …/:id` · `GET/PUT /api/admin/customer-auth/settings` · `/api/admin/cors-origins` | storefront customers, sign-in methods, CORS origins ([Storefront customers](#storefront-customers)) |
| `/api/customer/**` · `/oauth2/interaction/:uid/customer/*` | customer sign-in and account ([`packages/oauth2/README.md`](packages/oauth2/README.md#customer-endpoints)) |

A `locale` or `fallback` that is not enabled in `locales` answers 400 `locale_not_enabled`.
Filtering and sorting are only allowed on `indexed`/`unique` fields, so every storefront query hits an index.
`PATCH /api/auth/me` `{ locale }` sets the admin language of the signed-in user (`null` = follow the browser).
`/api/admin/*` requires a session and, per route, a permission (403 `forbidden` without it; see
[Users, groups and review](#users-groups-and-review)); `/api/content/*` is public. Every `/api/**` failure
answers `{ "error": { "code", "message", "issues"? } }`. Browsers on other origins can read
`/api/content/**` (GET only, no credentials) if their origin is listed in `cors.origins`; a preflight for any
`/api/content/<segment>` that is not a public content type (unknown, private, or a custom route mounted there)
answers 404, so mount custom cross-origin routes elsewhere.

## Languages and content groups

Admin Settings has six pages: Users, Groups, Content types (with a Groups tab), Languages, Customer sign-in and CORS
origins (Blocks and Theme sit in the **Page builder** group). Content groups and website languages are files in your
project, like content types:

```ts
// src/locales.ts: written by Settings > Languages (dev only)
import { defineLocales } from '@opencloudcms/schema';
export default defineLocales({ defaultLocale: 'en-US', locales: ['en-US', 'vi-VN'] });

// src/content-groups.ts: written by Settings > Content types > Groups (dev only)
import { defineContentGroups } from '@opencloudcms/schema';
export default defineContentGroups([{ key: 'shop', title: { 'en-US': 'Shop', 'vi-VN': 'Cửa hàng' }, order: 10 }]);

// opencloudcms.config.ts
import locales from './src/locales';
export default defineConfig({ database: { url: process.env.DATABASE_URL! }, ...locales });
```

Pass the groups to the module: `OpenCloudCmsModule.forRoot({ ..., contentGroups })` (`import contentGroups from './content-groups'`).
Supported locales: `en-US` (English, the default and the fallback everywhere), `vi-VN` (Tiếng Việt), `fr-FR`
(Français), `id-ID` (Bahasa Indonesia). The admin UI is translated into all four; each user picks a language
on the Account page. The vi/fr/id admin translations are machine-made and need review by native speakers.

Website strings use the same helpers as the admin (`defineMessages`, `createTranslator`, `formatDateTime`,
`formatNumber`, `localizedText`, `matchLocale`): import them from `@opencloudcms/core` in server components and from
`@opencloudcms/core/admin` in client components (`'use client'`), which also has `useLocale`, `useTranslator`,
`useFormat`. See [`packages/core/README.md`](packages/core/README.md#i18n).

Everything under `app/` that runs on the server (server components, route handlers, server actions,
middleware) resolves `@opencloudcms/core` through the `react-server` export condition to an i18n-only module: it
gets **only** the i18n API above, every other name of `@opencloudcms/core` is `undefined` there. That code needs
the Node runtime (not Edge). The generated `app/(site)/messages.ts` is server-only; a client component that
needs messages imports `defineMessages` from `@opencloudcms/core/admin` and keeps its own messages file.

## Page builder

Website pages are built with drag and drop in the admin (**Pages**, `/admin/pages`) and stored as content (the
core content type `opencloudcmsPage`: `title`, `path`, `seo`, `content`, per locale, draft/published). Blocks are
React components declared in your project:

```tsx
// src/blocks/product-grid/product-grid.block.tsx
import { b, defineBlock } from '@opencloudcms/core/blocks';

export default defineBlock({
  name: 'ProductGrid',
  label: { 'en-US': 'Product grid', 'vi-VN': 'Lưới sản phẩm' },
  category: 'commerce',
  fields: {
    heading: b.text({ default: 'Featured' }),
    products: b.entries('product', { limit: 12, sortable: true, filterable: true }),
  },
  render: ({ heading, products }) => (
    <section className="py-12">
      <h2 className="text-2xl font-semibold">{heading}</h2>
      <ul>{products.map((p) => <li key={p.documentId}>{String(p.name)}</li>)}</ul>
    </section>
  ),
});
```

Register it in `src/blocks/index.ts` (`defineBlocks([...coreBlocks, ProductGrid])`). `opencloudcms init` writes
everything else: the website renderer `app/(site)/[[...path]]/page.tsx`, the preview routes
`app/(site)/%5F_opencloudcms/preview/**` (URL `/__opencloudcms/preview`), the admin wrapper that passes the blocks to
the editor, `blockManifest(blocks)` in `src/app.module.ts` (publishing a page with an unknown block fails) and the
Tailwind sources. `render` must be isomorphic (it runs in the editor and on the website, and Nest imports the
file): no server-only APIs, no data fetching (data fields such as `b.entries` arrive resolved), no CSS imports
(Tailwind classes only). "View on website" previews the draft on the real site, for signed-in admins only. The editor autosaves with a draft
conflict check per page document, not per locale: two people editing different locales of the same page see a
conflict.
Until a page is published at `/`, the home shows a welcome page. Field kinds, preview, API and limits:
[`packages/core/README.md`](packages/core/README.md#page-builder). `examples/my-store` has a `ProductGrid` block
and `pnpm --filter my-store seed:pages` publishes `/` (the storefront below, its featured products with photos uploaded
to the media library, a banner carousel and an FAQ, English with a vi-VN translation), `/shop` (the composed blocks
below; three sample products first when the catalogue is empty), the category pages `/shop/ao`, `/shop/quan` and
`/shop/phu-kien` of the header's Shop menu, the product detail template (every product at `/products/<slug>`: tabs
and a tooltip badge), the Questions block on `/` (three seeded questions) and `/about`, all framed by the base page
below, plus `/landing`. Existing pages are skipped;
`pnpm --filter my-store seed:pages -- --force` replaces their content.

### Base pages, overlays and actions

A **base page** (Page builder > Pages > Base pages) is the frame pages sit in: its single root block is a **layout
block** built in the Block Builder with `Region` elements (header, footer, any other) and one `PageContent`, and each
region holds default blocks. Every page uses the default base page unless its **Page settings** pick another one or
none, and can keep, **replace** (drag blocks in for that page) or **hide** each region. **Overlay blocks** (root
element `Overlay`: a modal or a drawer, named) are built the same way and placed anywhere; a `Button` with an
**action** opens, closes or toggles one by name, or scrolls to an element. They render as native `<dialog>`
elements (focus kept inside, Esc, inert background, scroll lock, closed on navigation); pages without them ship no
extra JavaScript. Code uses the client API of `@opencloudcms/core/blocks/client` (`openOverlay`, `closeOverlay`,
`toggleOverlay`, `useOverlay`, `<OverlayTrigger>`).

`examples/my-store` shows all of it: the base page **Store** (the default) puts `StoreHeader` in the `header` region
of the `StoreFrame` layout and `StoreFooter` in `footer`, so `/`, `/shop` and `/about` no longer contain them; the
header's Contact button and the footer's "Write to us" link open the `ContactModal` named `lien-he` (a medium modal
with a contact form layout, email and phone links and a close button), and a ☰ button, hidden on desktop, toggles
the `MobileMenu` drawer `menu-mobile` (left, small) that holds the nav links hidden on mobile, its Shop submenu
expanding in place. `/landing` replaces the header with a simple
one (and its own contact popup) and hides the footer. Details:
[`packages/core/README.md`](packages/core/README.md#base-pages).

### Private content types

`private: true` types hold data the admin must see and the public must never reach (orders, customers, CVs):
`/api/content` answers 404 for them (as for an unknown type, CORS preflight included), the builders' type pickers
and references leave them out, entries are never published (no review, locales or version history), `readOnly`
fields are written only by server code through the injectable `PrivateEntriesService`, and their asset fields store
**private files**: no `/media` URL, sniffed against the field's `accept`, downloadable only by signed-in users with
`content.read`, deleted with the entry. `examples/my-store` has a private `order` type (`code`, `orderStatus`,
readOnly `items`, `total` and `customerId`, a PDF `invoice`), placed by signed-in shoppers through
`POST /api/store/orders` (see [Storefront customers](#storefront-customers)): `pnpm --filter my-store seed:orders` creates two orders with a
generated placeholder invoice (`-- --force` recreates them). Code that lists content for the public (webhooks,
search, a sitemap, a custom renderer) must skip private types. Details:
[`packages/core/README.md`](packages/core/README.md#private-content-types).

### Block Builder

Blocks can also be built without code in **Page builder > Blocks** (`/admin/settings/blocks`, dev only, like the Content
Type Builder): drop elements (`Box`, `Stack`, `Columns`, `Grid`, `Card`, `Slot`, `Heading`, `Text`, `Image`,
`Button`, `Badge`, `Price`, `Date`, `Divider`, `Spacer`) on a canvas, bind them to one entry or to a list of entries
of a content type, and save. The builder writes `src/blocks/<name>/<name>.block.ts`
(`export default defineComposedBlock({ ... })`, readable and editable by hand) and the managed index
`src/blocks/composed.ts`; commit both. `src/blocks/index.ts` spreads that index (written by `opencloudcms init`):

```ts
import { composedBlocks } from './composed';

export default defineBlocks([...coreBlocks, ...composedBlocks]);
```

A list block can carry a **fixed filter** (equality on an indexed or unique field, e.g. `active = true`): it is
applied when the page is resolved and wins over whatever filter a page editor stored. "Export as TSX" turns a
composed block into an ordinary TSX block built on the exported `ui` primitives. Limits: equality filters only,
and production needs a rebuild to see a new or changed block. Each element has a **style** panel (per-breakpoint
spacing, size, column tracks, colors and borders, hide on mobile/tablet/desktop) edited with a device toggle;
`brand:<name>` colors come from `src/theme.ts` (palettes edited in **Page builder > Theme** and previewed in the
builders). `examples/my-store` ships `ProductCard` (one product,
picked per page) and `ActiveProducts` (products with `active = true`, 4-column grid), and a storefront made only with
the builders (`StoreHeader`, `StoreHero`, `SectionHead`, `StoryBand`, `StoreFooter`: per-breakpoint columns such as
`2fr 3fr`, per-side spacing, borders, brand colors) themed by `src/theme.ts` (palettes `olive`, `clay`, `night`; the
site layout renders `<ThemeStyle theme={theme} />`). Details:
[`packages/core/README.md`](packages/core/README.md#composed-blocks-block-builder).

**Builder components.** The palette also has interactive elements (`Dropdown` for two-level menus, `Tooltip`,
`Accordion` with `AccordionItem`, `Tabs` with `TabPanel`, `Carousel`, `Icon`) and form controls (`Input`, `Textarea`,
`Select`, `Combobox`, `Radio`, `Checkbox`, `Switch`) inside a `Form` element, which submits its values to a
[page action](#page-actions). Box, Card and Button
take **hover colors** (`style.hover`: background, text, border), Buttons take an icon (`icon`, `iconPosition`,
`iconOnly`), and Image, Box and Card can be **clickable** (a bound `href`, e.g. `entryUrl` for a whole product card,
or a button `action`, including `run` for a page action); a list block can use a **carousel layout**. A **Templates** palette section inserts a two-level
nav menu, a mobile nav, an FAQ, product tabs, a banner carousel and a contact form layout, and a **search box**
(`/` or Ctrl/Cmd+K) filters the Block Builder palette and the Page builder block list. All content (tabs,
accordion bodies, slides, menu panels) is in the server HTML and usable before JavaScript loads (hover/focus menus,
native `<details>`, scroll-snap slides, native selects); the client runtimes come from
`@opencloudcms/core/blocks/client`. Every element works with the keyboard and on touch, with ARIA roles and states.
`examples/my-store` uses them: a logo linking to `/` and a "Shop" menu (Tops / Trousers / Accessories, in vi-VN
Áo / Quần / Phụ kiện) in `StoreHeader` and, expanding inline, in `MobileMenu`; the contact form layout in
`ContactModal`; `HomeBanner` (carousel) and `Faq` (accordion) on the home page; `ProductTabs` (Description / Specs /
Shipping, a tooltip on the delivery badge) and `ProductStrip` (clickable product cards in a carousel) on the product
detail template. Details: [`packages/core/README.md`](packages/core/README.md#builder-components).

### Page actions

Developers write **actions** in code and admins attach them in the builder to a Button, Image, Box or Card
(`action: { type: 'run' }`) or to a `Form`: a click or a submit then runs the action on the server through
`POST /api/actions/:name`, with the params the admin filled in, re-validated as untrusted input.

```ts
// src/actions/place-order.action.ts (registered with OpenCloudCmsModule.forRoot({ actions }))
export default defineAction('place-order', {
  label: { 'en-US': 'Place order', 'vi-VN': 'Đặt hàng' },
  params: { productId: p.entryRef('product', { required: true }), qty: p.number({ min: 1, max: 99, default: 1 }) },
  requireCustomer: true,
  rateLimit: { perCustomer: 10, perIp: 30, windowSec: 60 },
  run: async ({ params }, ctx) => { /* ctx.entries, ctx.private, ctx.customer */ },
});
```

An optional browser half (`defineActionClient` from `@opencloudcms/client`, in `src/actions/<name>.client.ts`)
adds client checks and what happens on success or error; the builder reads `GET /api/actions/manifest`, so the
browser never imports an action file. `sign-in`, `sign-out` and `navigate-back` are built in. `examples/my-store`
has `place-order` (a button in `ProductTabs` on the product detail template) and `contact-submit` (the form in
`ContactModal`). Details:
[`packages/core/README.md`](packages/core/README.md#page-actions).

### Collection lists and detail pages

- **Collection list** (Block builder, "Data" category): a list inside a block. Its children repeat for each entry of
  its content type (filters, sort, limit 1–50, grid / list / carousel layout, empty text, page-editor options), the
  rest of the block renders once: my-store's `Questions` block shows its heading once and a Card per `question`.
- **Slug fields** hold the entry id unless the field has a `pattern` (`{name}`, `{name}-{id6}`, …): then the slug is
  generated accent-free (`Áo Thun Trắng` → `ao-thun-trang`), unique per type and locale, editable in the entry form
  ("Regenerate" goes back to the pattern).
- **Detail pages** (opt-in per content type, "Detail page" on the content type page): `detailPage: { path:
  '/products/{slug}', slugField: 'slug' }` plus one template page ("New detail template" in Pages) render every
  entry at its URL; unknown slugs, drafts and private entries are 404, and an exact page path always wins. `entryUrl`
  links use the detail path when a block has no `urlPattern`. my-store: `product` has one, so products added later
  get their page and their cards link to it. Details: [`packages/core/README.md`](packages/core/README.md#collection-lists-and-detail-pages).

## Users, groups and review

Access is granted by **permission groups**. A user belongs to one or more groups; their permissions are the
union of the groups' permissions, recomputed on every request. The permissions are fixed by the framework:

| Permission | Allows |
|---|---|
| `content.read` | list/read entries (drafts and published), versions, assets, taxonomies |
| `content.create` · `content.update` · `content.delete` | create, edit drafts (and upload assets, add terms), delete |
| `content.submit` | submit for review / withdraw (`review: true` types) |
| `content.publish` | approve & publish, reject, unpublish, edit while In review, publish directly (any type) |
| `settings.users` · `settings.groups` · `settings.content-types` · `settings.languages` | the Settings pages |
| `settings.customer-auth` · `settings.cors` | Settings > Customer sign-in, Settings > CORS origins |
| `customers.read` · `customers.manage` | the customers API (list, read / disable, rename) |

Seed groups: **Super Admin** (`super-admin`, a system group that always has every permission and cannot be
edited or deleted; the last active Super Admin cannot be removed), **Contenter** (`content.read/create/update/
delete/submit`) and **Reviewer** (`content.read/update/publish`). Manage them in Settings > Groups; assign them
in Settings > Users. A user who is not a Super Admin can neither grant a permission they do not hold (to a
group or through a group they assign) nor modify a Super Admin user in any way. Details:
[`packages/oauth2/README.md`](packages/oauth2/README.md#groups-and-permissions).

Content types with `review: true` (the Builder's "Require review before publishing" switch) follow a review workflow:
Draft → **Submit** (`content.submit`) → In review (locked for the submitter, who may **Withdraw**) →
**Approve & publish** (`/approve`, `content.publish`) or **Reject** with a note (back to Draft, the note is
shown to the author until the next submit). A `content.publish` holder can also publish a draft directly.
Without `review`, `content.update` is enough to publish. The admin shows a Status column, a "Pending review"
filter and a pending count on the home page for reviewers.

## Storefront customers

A storefront's shoppers are **customers**, a separate account realm from admin users: a customer session never
works on an admin route, and an admin session never works on a customer route. The embedded OAuth2/OIDC server
serves several clients: the admin, the site's own BFF (`opencloudcms-storefront`, cookie `oc_customer`), mobile apps
(`opencloudcms-storefront-mobile`, PKCE + bearer tokens) and browser storefronts on another domain
(`opencloudcms-storefront-web`). Customers sign in with a **phone number or email**, by **one-time code or
password**; the first code sign-in of an unknown identifier creates the account. The admin chooses which kinds and
methods are on (Settings > Customer sign-in) and which other origins may call the API (Settings > CORS origins).

```ts
// src/app.module.ts
OpenCloudCmsModule.forRoot({
  // ...
  auth: { storefront: { enabled: true } },     // login page: /account/login (storefront.loginPath)
  authHooks: [authHooks],                      // src/extensions/auth.hooks.ts
  otp: {                                       // dev: fixed code 123456, printed in the server log
    generator: new FixedOtpGenerator('123456'),
    senders: { sms: new ConsoleOtpSender(), email: new ConsoleOtpSender() },
  },
});
```

OTP creation (`generator`) and delivery (`senders`, one per channel: plug in your SMS gateway and mailer) are separate.
With `NODE_ENV=production` the app refuses to boot with `FixedOtpGenerator`, or with an enabled kind whose channel has
no sender or a `ConsoleOtpSender`.

Project routes for customers go under `/api/store/**` (`/api/customer/**` belongs to the framework; customer-scope
CORS for project routes covers `/api/store/**` only, so keep them there if another origin calls them) and use
`@CustomerAuth()` + `@CurrentCustomer()`; write private entries on the customer's behalf with
`PrivateEntriesService.create(apiId, data, { customer: { id } })` (the entry hooks then see
`ctx.actor = { kind: 'customer', id }`).

`examples/my-store` has the whole flow: `/account/login` (shows only the enabled methods), `/account` (orders, quick
order, set/change password, sign out), `/account/orders/<code>`, `POST/GET /api/store/orders` (`src/store`: prices
read from the published products, `customerId` from the signed-in customer, others' orders are 404), an
`order.hooks.ts` with `afterCreate` and an `auth.hooks.ts`. Its storefront (with the fixed code `123456` and
console senders) is on only when `OPENCLOUDCMS_DEV_OTP=1` is set, which `pnpm --filter my-store dev` does, and never
with `NODE_ENV=production` (`src/dev-otp.ts`); started any other way, `/api/customer/**` answers 404. Run it, open
`/account`, sign in with `0912345678` and the code `123456` from the server log, place an order, and find it in the
admin's Order list with its `customerId`. On `/account`, add an email (a code is sent to it too), set a password, and
sign in again with that email and the password. Details: [`packages/oauth2/README.md`](packages/oauth2/README.md#customer-sign-in-storefront).

## AI agent (MCP)

`@opencloudcms/mcp` lets an AI agent (Claude Code, Cursor, any MCP client) build content types and entries through the
same permission checks as the admin. Create a project with it using `opencloudcms init my-site --mcp` (or answer yes to
the prompt), or add it to an existing one: see [`packages/mcp/README.md`](packages/mcp/README.md). Then create a key
in the admin under **Account > API keys**, `export OPENCLOUDCMS_API_KEY=<key>`, and copy `.mcp.json.example` to
`.mcp.json` (it reads the key from that variable; `.mcp.json` is gitignored, do not commit it):

```json
{ "mcpServers": { "opencloudcms": { "type": "http", "url": "http://localhost:4000/api/mcp",
  "headers": { "Authorization": "Bearer ${OPENCLOUDCMS_API_KEY}" } } } }
```

Agents write drafts only unless the key allows publish or delete. Every project also gets an `AGENTS.md` with the
rules for coding agents (schema-as-code, never edit `migrations/` or `src/generated/` by hand).

## Storefront code

Website code that calls the backend uses one SDK, [`@opencloudcms/client`](packages/client/README.md), imported from
that single path everywhere (server components get a server build through the `react-server` condition, the NestJS
server a CommonJS build):

- **Client components** — `app/providers.tsx` (`'use client'`) wraps the site in
  `<OpenCloudCmsProvider signInPath="/account/login">`; components use `useCustomer()` (`{ customer, loading,
  refresh }`), `useSignIn()`, `useSignOut()` and `useClient()` (`.auth`, `.account`, `.request` for project routes
  such as `/api/store/orders`). Errors are `ApiError`s; `errorMessage(err, locale)` gives en-US / vi-VN texts.
- **Server components** — `getCustomer()`, `requireCustomer()`, `serverClient()` (forwards the request's cookie) and
  `publicClient()` (cacheable).
- **Content** — `opencloudcms generate` writes `src/generated/client.ts` with a typed `cms`
  (`cms.product.bySlug('x')` → `Product | null`), usable on both sides.
- **Utilities** — `utils.formatMoney`, `utils.formatDate`, `utils.normalizeIdentifier`, `utils.safeReturnTo`,
  `utils.buildQuery`.
- **Imports** — `tsconfig.json` maps `@/*` to `src/*`, so Next-compiled files (`app/**`) import `@/blocks`,
  `@/generated/client`, `@/locales`, `@/theme` instead of `../../../src/…`. Code compiled by the NestJS server
  (`src/**`) keeps relative imports (`tsc` does not rewrite `paths`); browser-only files under `src/`
  (`src/actions/*.client.ts`, `src/actions/client.ts`) are excluded from `tsconfig.server.json`.

`opencloudcms init` sets all of this up. In `examples/my-store` the account pages (`app/(site)/account`) are built on
the SDK, `/account/login` opened without an interaction redirects to the sign-in on the server, and the store header
has an account entry: the code block `HeaderAccount` (`src/blocks/header-account`, placed in `StoreHeader`'s slot by
`pnpm seed:pages`; re-run it with `-- --force` on an existing database) shows "Sign in" (vi-VN "Đăng nhập") and
brings the shopper back to the page they were on, or their name with "Sign out" once signed in. A code block whose
render needs hooks delegates to a `'use client'` component, as `header-account.block.tsx` does with `AccountMenu`.

## Changes and upgrades

Breaking changes, upgrade steps (migrations to run, files to add) and additions are listed per version in
[`CHANGELOG.md`](CHANGELOG.md). All `@opencloudcms/*` packages share one version: keep them on the same version in
your project (`opencloudcms init` writes `^<version>` for each).

## Assets

Upload and storage live in `@opencloudcms/assets`. Pass `assets` on `OpenCloudCmsModule.forRoot` to enable multipart
upload, WebP variants, and (for `local`) static serving under `publicBaseUrl`. Omit `assets` to keep
register-by-URL only (no upload, no disk writes).

```ts
// src/app.module.ts
import path from 'node:path';

const projectRoot = findProjectRoot(__dirname);

OpenCloudCmsModule.forRoot({
  root: projectRoot,
  // ...
  assets: {
    provider: 'local', // or 's3' | 'gcs' (optional SDK peers)
    local: { root: path.join(projectRoot, 'uploads'), publicBaseUrl: '/media' },
  },
});
```

`examples/my-store` uses the local provider (`assets/` on disk, served under `/media`).

## Extensions

```ts
// src/extensions/product/product.hooks.ts
export default defineHooks('product', {
  beforePublish: async (doc) => { /* throw to block */ },
  afterPublish:  async (doc) => { /* revalidateTag('product'), search indexing, webhooks */ },
});
```

All `EntryHooks` members (each is optional, receives a `ctx`):

| Hook | When |
| --- | --- |
| `beforeCreate(data, ctx)` / `beforeUpdate(data, ctx)` | Before the write; may return modified data |
| `afterCreate(entry, ctx)` / `afterUpdate(entry, ctx)` | After the write is committed, with the stored draft |
| `beforePublish(doc, ctx)` / `afterPublish(doc, ctx)` | Around publishing (and review approval) |
| `inPublishTransaction(documentId, ctx)` | Inside the publish transaction; `ctx.db` is that transaction |
| `beforeUnpublish(documentId, ctx)` / `afterUnpublish(documentId, ctx)` | Around unpublishing |
| `beforeDelete(documentId, ctx)` / `afterDelete(documentId, ctx)` | Around deleting |
| `beforeTransition(documentId, action, ctx)` / `afterTransition(documentId, action, ctx)` | Review `submit`, `withdraw`, `reject` (`approve` runs the publish hooks); `before` runs in the transition transaction (`ctx.db`) once the transition is allowed, `after` runs after commit |

`ctx.actor` says who caused the change: `{ kind: 'admin', id }`, `{ kind: 'customer', id }` or `{ kind: 'system' }`
(code calling the service without a user).

Error semantics: a `before*` hook that throws aborts the operation and nothing is written (the thrown error becomes
the response, so throw an HTTP exception such as `ConflictException` to choose the status). An `after*` hook that
throws propagates as the request error even though the change is already committed.

Customer account events have their own hooks, registered with `authHooks: [...]` on `OpenCloudCmsModule.forRoot`:

```ts
// src/extensions/auth.hooks.ts
export default defineAuthHooks({
  beforeSignUp: async (input, ctx) => { /* return a modified input, or throw new AuthHookError(code, message) */ },
  afterSignUp: async (customer, ctx) => { /* welcome email, CRM */ },
  afterSignIn: async (customer, ctx) => { /* ctx.method: 'otp' | 'password', ctx.clientId */ },
  afterSignOut: async (customer, ctx) => {},
  afterPasswordChange: async (customer, ctx) => { /* ctx.reason: 'set' | 'change' | 'reset' */ },
});
```

They run after the change is committed with `ctx = { db, ip?, userAgent? }`. `afterSignIn` also fires when a mobile or
web client exchanges a code obtained by silent SSO (no sign-in page shown). Details:
[`packages/oauth2/README.md`](packages/oauth2/README.md#customer-auth-hooks).

## Roadmap

- v0.2: markets/sites/currencies as first-class entities, RBAC scoped by market + locale, webhooks, ~~asset upload with storage adapters (local/S3/GCS via `@opencloudcms/assets`)~~ (done)
- v0.3: ~~page builder, Next.js preview (draft mode)~~ (done), ~~storefront SDK (`@opencloudcms/client`), customer sign-in, page actions~~ (done)
- v0.4: plugin API (custom field kinds, storage), scheduled publishing, translation workflow, ~~`opencloudcms init` scaffolder~~, ~~npm releases~~ (done)

## License

MIT
