# @opencloudcms/core

NestJS module of OpenCloudCMS: the content engine, the delivery and admin APIs, the Content Type Builder, login
(via `@opencloudcms/oauth2`) and the embedded admin UI at `/admin`. Most projects get a working setup from
`npx @opencloudcms/cli init my-cms`; this page describes what that setup does.

## Usage

```ts
// src/app.module.ts
@Module({
  imports: [
    OpenCloudCmsModule.forRoot({
      root: path.resolve(__dirname, '..'),
      config,           // opencloudcms.config.ts
      contentTypes,     // src/generated
      contentGroups,    // src/content-groups.ts (optional)
      hooks,            // src/extensions
    }),
  ],
})
export class AppModule {}

// src/main.ts
const app = await NestFactory.create(AppModule, { bodyParser: false });
await app.listen(Number(process.env.PORT ?? 4000));
```

**`bodyParser: false` is required.** `@opencloudcms/core` registers the JSON and urlencoded parsers itself and
leaves `/oauth2` (the OIDC provider) alone; Nest's built-in parser would consume the provider's request
bodies and the login flow breaks. The parsers only run for backend paths (`/api`, `/oauth2/interaction`):
host-added controllers must live under `/api`, or the host applies its own body parser to its own paths,
otherwise `req.body` is `undefined`.

Fixed paths, none configurable: UI `/admin`, API `/api`, auth `/oauth2`, delivery API `/api/content`.

## Options

| Option | Default | |
|---|---|---|
| `root`, `config`, `contentTypes`, `hooks` | | project root, resolved config, generated registry, entry hooks |
| `contentGroups` | none | `import contentGroups from './content-groups'`: sidebar groups; a content type's `group` must name one of them |
| `schemaEditable` | `NODE_ENV !== 'production'` | Content Type Builder writes schema files and migrations; Settings may rewrite `src/locales.ts` and `src/content-groups.ts` |
| `autoMigrate` | `false` | apply pending migrations at startup instead of refusing to start |
| `auth` | `{}` | non-secret auth settings (`@opencloudcms/oauth2`: TTLs, password policy, rate limit, OIDC IdP) |
| `web` | `{ enabled: true, dir: process.cwd(), dev: NODE_ENV !== 'production' }` | serve the project's Next app (admin at `/admin`, website at `/`) from Nest. `enabled: false` is API-only and never loads `next`; `/admin` is then 404, and the auth flow still redirects to `/admin/login`, so the host must serve its own UI there |
| `cors.origins` | none | exact origins (no wildcard) allowed to read `/api/content/**` cross-origin |
| `pages.blocks` | none | the project's block manifest (`blockManifest(blocks)` from `src/blocks`); publishing a page that uses another block fails with 422 `unknown_block`, and the `b.richText` values it lists are normalized on save. Absent: no check, no normalization on save, WARN at boot |
| `env` | `process.env` | environment for the auth module (tests) |

CORS applies to `GET`, `HEAD`, `OPTIONS` on `/api/content/**` only, without credentials. No other route
sends CORS headers; the admin UI is same-origin. Only routes the public API serves (public content types and the
asset lookup `/api/content/assets`) get CORS headers: a preflight (`OPTIONS`) for any other `/api/content/<segment>`
(an unknown or private type, or a custom route you mount under `/api/content`) answers 404 without CORS headers, so a
private type cannot be told from a missing one. Mount custom cross-origin routes outside `/api/content`.

The browser must reach the admin at the public URL (`OPENCLOUDCMS_PUBLIC_URL`, default `http://localhost:PORT`). Opening it at another address (`127.0.0.1`, a LAN IP) makes setup and login fail with `origin_mismatch`; open the configured URL or set `OPENCLOUDCMS_PUBLIC_URL` to the address you use.

## Environment

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres connection (read by `opencloudcms.config.ts`) |
| `PORT` | default `4000` |
| `OPENCLOUDCMS_SECRET` | required, at least 32 bytes (`opencloudcms init` generates one) |
| `OPENCLOUDCMS_PUBLIC_URL` | optional in dev (default `http://localhost:${PORT ?? 4000}`), required when `NODE_ENV=production` |
| `OPENCLOUDCMS_ADMIN_EMAIL`, `OPENCLOUDCMS_ADMIN_PASSWORD` | seed the first Super Admin without the setup page |

## Admin and website (Next inside Nest)

The project runs one Next app (`app/(admin)` + `app/(site)`) inside the Nest process. Nest handles `/api/**`
and `/oauth2/**`; everything else goes to Next, loaded from the project (`next`, `react`, `react-dom` are
optional peer dependencies, not needed with `web.enabled: false`). The admin ships as `@opencloudcms/core/admin`,
`@opencloudcms/core/admin/layout` and `@opencloudcms/core/admin/theme.css` (ESM in `dist/admin`, bundled by the
project's Next). `/admin/**` is served with a CSP using a per-request nonce plus `X-Robots-Tag: noindex`;
`/` gets no CSP.

Production needs `NODE_ENV=production`, `OPENCLOUDCMS_PUBLIC_URL` and a built `.next` (`pnpm build` in the project,
before `pnpm start`). Without a build, web routes answer 503 (`Web UI chưa được build. Chạy \`pnpm build\` rồi khởi động lại.`).
`.next/cache` is on local disk, so run a single instance.

Working on the admin inside this monorepo: `pnpm --filter @opencloudcms/core dev:admin` (`tsc -w`) next to
`pnpm --filter my-store dev`. `dev:admin` does not copy `theme.css`; run `pnpm --filter @opencloudcms/core build`
once on a fresh checkout first.

## Page builder

Website pages are **data** (the core content type `opencloudcmsPage`), built with drag and drop in the admin
(`/admin/pages`, [Puck](https://puckeditor.com) `0.24.1`, pinned). Blocks are **code** in the project.

### Blocks

```tsx
// src/blocks/product-grid/product-grid.block.tsx
import { b, defineBlock } from '@opencloudcms/core/blocks';

const COLUMNS = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-3', 4: 'sm:grid-cols-4' } as const;

export default defineBlock({
  name: 'ProductGrid',                       // stable key stored in pages: PascalCase, unique
  label: { 'en-US': 'Product grid', 'vi-VN': 'Lưới sản phẩm' },
  category: 'commerce',                      // group in the editor's component list
  icon: 'layout-grid',                       // lucide icon name
  fields: {
    heading: b.text({ label: 'Heading', default: 'Featured' }),
    columns: b.select({ options: [2, 3, 4], default: 3 }),
    products: b.entries('product', { limit: 12, sortable: true, filterable: true }),
  },
  render: ({ heading, columns, products }) => (
    <section className="py-12">
      <h2 className="text-2xl font-semibold">{heading}</h2>
      <div className={`grid gap-6 ${COLUMNS[columns]}`}>
        {products.map((p) => <p key={p.documentId}>{String(p.name)}</p>)}
      </div>
    </section>
  ),
});
```

```ts
// src/blocks/index.ts
import { coreBlocks, defineBlocks } from '@opencloudcms/core/blocks';
import ProductGrid from './product-grid/product-grid.block';

export default defineBlocks([...coreBlocks, ProductGrid]);
```

`defineBlocks` throws on a duplicate or non-PascalCase `name`, an unknown field kind or a `default` of the wrong
type. `coreBlocks`: `Section`, `Columns`, `Grid`, `Spacer`, `Divider`, `Heading`, `Text`, `Image`, `Button`,
`ButtonGroup`, `Card`, `Badge`, `Hero`, `FeatureList`, `CallToAction`, `FAQ`, `EntryList` (any content type:
pick or query, list/grid/table).

| Builder | Stored in the page | `render` receives | Editor input |
|---|---|---|---|
| `b.text`, `b.longText` | string | string | input / textarea |
| `b.richText` | HTML string (normalized: only what the editor produces) | rendered node (sanitized HTML) | rich text editor |
| `b.number`, `b.boolean`, `b.select`, `b.radio` | value | value | matching input |
| `b.link` | `{ kind: 'url', href }` or `{ kind: 'page', documentId }` | `{ href }` (page path resolved; `null` if gone) | URL or page picker |
| `b.image` | `{ assetId?, src, alt }` | `{ src, alt, width?, height? }` | asset picker or URL |
| `b.color`, `b.spacing` | design-system token (`primary`, `muted`, `4`, …) | token | token list |
| `b.entry(apiId)` | `{ documentId }` | resolved entry or `null` | entry search |
| `b.entries(apiId, opts)` | `{ mode: 'pick', ids }` or `{ mode: 'query', filter, sort, limit }` | entry array | pick, or a filter on indexed/unique fields |
| `b.list({ ...fields })` | array of objects | array of objects | repeatable rows |
| `b.slot({ allow?, max? })` | nested blocks | `ReactNode` | drop zone |

Rich text is parsed with the editor's schema (tiptap, the extensions of Puck's `richtext` field) and written back
(`normalizeRichText`): other tags, event handlers, `style` other than text alignment and links other than
`http(s)`/`mailto`/… (no `javascript:`) are dropped. The server does it on save (blocks listed with `richText` paths in
`pages.blocks`), `readPageContent` on read, and the website renders it in place (no stored HTML is ever written
unsanitized).

Only declared fields are stored. `version` (default `1`) is stored as `_v` on every block; when the props change
shape, bump it and add `migrate: [{ from: 1, up: (props) => ({ ...props, … }) }]` (run when a page is read).

**Rules for `render`** (the same file runs in the editor, in the browser, on the website, in a server component,
and is imported by Nest for `blockManifest`):

- isomorphic: no server-only APIs (`fs`, `next/headers`, …), no `fetch`, no database access; data comes in
  through `b.entry` / `b.entries` / `b.link` / `b.image`, resolved in batches before rendering;
- no CSS imports: Tailwind classes only, written out in full (`grid-cols-${n}` is never generated). The project's
  `app/globals.css` scans the core blocks and `src/blocks`;
- interactive parts go in a child component marked `'use client'`.

### Composed blocks (Block Builder)

**Page builder > Blocks** (`/admin/settings/blocks`, permission `settings.content-types`) builds blocks without code:
drag elements onto a canvas, bind them to a content type, save. Like the Content Type Builder it writes files, so
saving works only where the schema is editable (dev); in production the screens are read-only and a new or changed
block needs a rebuild and deploy. Each block is one file that you commit and may edit by hand:

```ts
// src/blocks/active-products/active-products.block.ts (examples/my-store)
import { defineComposedBlock } from '@opencloudcms/core/blocks';

export default defineComposedBlock({
  id: 'blk_activeprods01',              // ^blk_[a-z0-9]{6,}$, stable
  name: 'ActiveProducts',               // PascalCase, stored in pages, cannot change after the first save
  label: { 'en-US': 'Products on sale', 'vi-VN': 'Sản phẩm đang bán' },
  category: 'commerce',
  version: 1,                           // bumped by the builder on breaking changes
  binding: {
    apiId: 'product',
    mode: 'collection',                 // or 'single' (one entry picked in the page editor); omit for a static block
    filter: [{ field: 'active', value: true }],   // fixed filter: always applied
    sort: { field: 'createdAt', direction: 'desc' },
    limit: 8,
    layout: { kind: 'grid', columns: 4 },
    options: { emptyText: { 'en-US': 'No products on sale yet.' } },
  },
  fields: {},                           // manual fields: text, longText, richText, number, boolean, select, image, link
  tree: {
    el: 'Card',
    props: { padding: '4' },
    children: [
      { el: 'Heading', props: { level: 3 }, bind: { text: { from: 'entry', path: 'name' } } },
      { el: 'Price', props: { showCurrency: false }, bind: { value: { from: 'entry', path: 'price' } } },
    ],
  },
});
```

The builder also rewrites `src/blocks/composed.ts` (`export const composedBlocks = [...]`, sorted by name). It never
edits `src/blocks/index.ts`, which must spread that list (`opencloudcms init` writes it; the Blocks page warns when
it is missing):

```ts
import { composedBlocks } from './composed';

export default defineBlocks([...coreBlocks, ...composedBlocks, ProductGrid]);
```

- **Elements:** `Box`, `Stack`, `Columns`, `Grid`, `Card`, `Slot` (a drop zone for other blocks; not inside a
  collection item), `Heading`, `Text`, `Image`, `Button`, `Badge`, `Price`, `Date`, `Divider`, `Spacer`. `props` take
  design tokens only (colors `primary`, `muted`, …; spacing `0`–`24`; sizes and variants such as `level: 1–4`,
  Button `variant`/`size`, Badge `variant`, Image `ratio`/`rounded`, Price `showCurrency`, Date `format`/`timeZone`).
  Interactive and form elements (`Dropdown`, `Tooltip`, `Accordion`, `Tabs`, `Carousel`, `Icon`, `Input`, …), hover
  colors and clickable images and cards: see [Builder components](#builder-components).
- **Bind sources** (`bind: { <prop>: source }`): `{ from: 'entry', path }`, `{ from: 'entryUrl' }` (from
  `binding.urlPattern`, e.g. `/products/{slug}`, else the type's detail path), `{ from: 'field', name }` (a manual
  field), `{ from: 'const', value }`.
  Kinds must match: text props ← text/longText/slug/email, `Text.html` ← richText, `Image.src` ← asset/url, `Price` ←
  number/money, `Date` ← date/datetime, `Button.href` ← url. Reference, taxonomy and multiple fields cannot be bound.
  `showIf: { from: 'entry' | 'field', path | name, is: 'present' | 'absent' }` hides an element.
- **Fixed filters** are equality only, on `indexed` or `unique` fields. They are enforced when the page is resolved
  and win over the page editor's filter on the same field (a page that stores `active: 'false'` still lists only
  `active = true`); picked entries that do not match are dropped. `options.editorFilter` / `editorSort` /
  `editorLimit` / `editorLayout` (collection only, default off) let page editors add filters, change the sort or
  limit, or pick the layout.
- **Versions:** removing or renaming a manual field, changing its kind, or changing `binding.apiId`, `mode`, or adding
  or removing the binding bumps `version`. If pages use the block the builder asks first (409 `block_in_use`).
- **Assets:** an `Image` bound to an asset field shows the asset: the ids are resolved in one call per page
  (`GET /api/content/assets?ids=`, public, at most 100 ids, `{ id, url, alt, width, height, mimeType }`).
- **Export as TSX** (eject) turns a composed block into an ordinary `<name>.block.tsx` built on the public `ui`
  primitives (`ui.Box`, `ui.Stack`, `ui.Columns`, `ui.Grid`, `ui.Card`, `ui.Heading`, `ui.Text`, `ui.Image`, `ui.Button`,
  `ui.Badge`, `ui.Price`, `ui.DateText`, `ui.Divider`, `ui.Spacer`, `ui.layoutClass`, `ui.safeHref`, and for the
  builder components `ui.Icon`, `ui.Tooltip`, `ui.Accordion`, `ui.AccordionItem`, `ui.Dropdown`, `ui.Tabs`,
  `ui.Carousel`, `ui.Input`, `ui.Textarea`, `ui.Select`, `ui.Combobox`, `ui.Radio`, `ui.Checkbox`, `ui.Switch`) and
  `composedHelpers`; both are exported from `@opencloudcms/core/blocks` for hand-written blocks too. The block leaves
  `composed.ts`: add the printed import and list entry to `src/blocks/index.ts`.

### Style

Each composed node may carry a `style` (`NodeStyle` from `@opencloudcms/schema`), edited in the Block Builder's style
panel and validated on save (422 `invalid_block` with the path of a bad value):

```ts
{ el: 'Columns', props: { tracks: { base: ['1fr'], md: ['2fr', '3fr'] }, alignY: 'center', gapX: '24px' },
  style: { padding: { base: { t: '8', b: '8' }, md: { t: '24', b: '24' } }, background: 'brand:surface',
           borderWidth: '1', borderSides: ['b'], borderColor: 'brand:line', hidden: { base: true, md: false } },
  children: [ /* … */ ] }
```

- **Breakpoints:** `base` (mobile, all widths), `md` (≥ 768px), `lg` (≥ 1024px). A value is plain or
  `{ base?, md?, lg? }`; a missing breakpoint inherits the smaller one. `hidden` is `{ base?, md?, lg?: true }` (the
  element's own display is restored where it is not hidden). Responsive: `padding`, `margin` (`{ t?, r?, b?, l? }`),
  `width`, `maxWidth`, `height`, `minHeight`, `span` (1–12 or `'full'`, inside `Columns`/`Grid`). Single values:
  `background`, `color`, `borderWidth`, `borderSides`, `borderColor`, `radius`.
- **Value grammar:** a length is a spacing token `0` `2` `4` `6` `8` `12` `16` `24` (Tailwind's spacing scale), a
  custom `<number><px|rem|em|%|vw|vh>` (at most 10000; negative only in `margin`) or `auto` (width, height, margin).
  A track (Columns `tracks`, 1–12 per breakpoint) is `<n>fr` (1–12, rendered `minmax(0,<n>fr)`), `auto` or a length.
  A color is a semantic token (`primary`, `secondary`, `muted`, `accent`, `background`, `foreground`, `destructive`),
  `brand:<name>` or hex (`#rgb`, `#rrggbb`, `#rrggbbaa`). `radius`: `none` `sm` `md` `lg` `xl` `full` or px;
  `borderWidth`: `0` `1` `2` `4` or px. Anything else is rejected, and skipped again by the renderer.
- **Tokens vs custom:** tokens follow the admin/website theme (`globals.css`); custom values are exact. Either way the
  value travels in a `--ocms-*` CSS variable on a literal class (`pt-(--ocms-pt)`, `md:grid-cols-(--ocms-cols-md)`), so
  Tailwind's `@source` scan of `dist/blocks` sees every class and no user text becomes CSS. A style property replaces
  the element's token class for the same property (e.g. style padding drops a Box's `padding` token).
- **Brand colors:** `brand:<name>` reads `var(--ocms-color-<name>)`, a color of `src/theme.ts`:

  ```ts
  import { defineTheme } from '@opencloudcms/schema';
  export default defineTheme({
    colors: { surface: { label: 'Surface' }, ink: { label: 'Ink' }, accent: { label: 'Accent' } },
    palettes: {
      light: { label: 'Light', values: { surface: '#fbf8ef', ink: '#28291e', accent: '#3d462c' } },
      night: { values: { surface: '#19322b', ink: '#f3f5f3', accent: '#bfcfc6' } },
    },
    activePalette: 'light',
  });
  ```

  Names match `^[a-z][a-z0-9-]{0,31}$`; every palette gives every color a hex value. **Page builder > Theme**
  (`/admin/settings/theme`) edits the file through `GET`/`PUT /api/admin/theme` (read: `content.read`; write:
  `settings.content-types`, dev only); the builders' palette select previews a palette without saving.
- **`ThemeStyle`:** render `<ThemeStyle theme={theme} />` (from `@opencloudcms/core/blocks`, server-safe) in the
  website `<head>`; it writes `:root{--ocms-color-<name>:<hex>;…}` for `activePalette`, or for `palette="night"`. An
  invalid theme renders nothing (one console warning).
- **Hand-written and ejected TSX blocks:** every `ui` primitive takes `style`; Export as TSX prints each node's `style`
  and its layout props (`tracks`, responsive `direction`, `justify`, `wrap`, `fit`, `aspect`, …) as literals. For your own elements,
  `ui.styleProps(style, display?)` returns `{ className, style }`; put your token classes first and its classes last
  through tailwind-merge (`cn`/`twMerge`), since Tailwind emits `h-(--ocms-h)` before `h-9` and a plain string join
  lets the token class win:

  ```tsx
  const sp = ui.styleProps(props.style, 'flex');   // display restored where not hidden
  return <div className={twMerge('flex h-9 rounded-md', sp.className)} style={sp.style}>…</div>;
  ```

  `ui.cssLength`, `ui.cssColor`, `ui.cssTracks`, `ui.resolveTracks` and `ui.layoutClass` / `ui.layoutStyle` expose the
  same conversions.

### Base pages

A **base page** is the frame pages sit in (header, footer, any other region). It is a row of the page type with
`kind: 'base'` (no `path`, never served by `by-path`, the sitemap of shadowed paths or the public page list), edited
in **Page builder > Pages > Base pages** with the same drafts, publish, versions, locales and permissions as pages.

- Its content is exactly **one layout block** at root (422 `invalid_base_root` on publish otherwise): a composed
  block whose tree holds `Region` elements (`props: { name, label?, allow? }`, `name` `^[a-z][a-z0-9-]{0,31}$`,
  unique in the block) and exactly one `PageContent`. Each region is a slot field `region__<name>` holding the
  region's default blocks; `PageContent` (field `pageContent`) is where each page's blocks go. A layout block cannot
  be placed anywhere else (422 `layout_block_misplaced`).
- One base page may be the **default** (`PUT /api/admin/pages/bases/default { documentId | null }`, permission
  `content.publish`; only a published base, 409 `base_not_published`). The default cannot be unpublished or deleted
  (409 `base_is_default`); a base that pages use cannot be deleted, nor unpublished without `force` (409
  `base_in_use`, the pages in `issues`). Publishing shows "used by N pages" (`GET /api/admin/pages/bases/:id/usage`).
- A page chooses its base in **Page settings**, stored page-level (same for every locale) in `layout`:

```ts
layout: null                                    // the default base page, every region as is
      | { baseId?: string | null;               // absent: the default base; an id; null: no base page
          regions?: Record<string, 'default' | 'replace' | 'hide'> }  // absent region: 'default'
```

  `replace` takes the page's own blocks for that region from its root props `region__<name>` (localized page
  content); `hide` renders nothing there.
- The website (`createCmsPage`) loads the base (published, or the draft in draft mode, in the page's locale with the
  default-locale fallback), composes it with `composeWithBase` (exported from `@opencloudcms/core/blocks`) and
  resolves the data blocks of both. A missing or unpublished base renders the page without a frame and logs one
  warning. When there is no default base page, the site remembers that for up to 30 s, so a base page newly made
  the default can take up to 30 s to appear on pages that were already visited.

```ts
// examples/my-store/src/blocks/store-frame/store-frame.block.ts (tree)
{ el: 'Stack', props: { direction: 'vertical', gap: '0' }, children: [
  { el: 'Region', props: { name: 'header', label: { 'en-US': 'Header' } } },
  { el: 'PageContent' },
  { el: 'Region', props: { name: 'footer', label: { 'en-US': 'Footer' } } },
] }
```

### Overlays and button actions

An **overlay block** is a composed block whose root is `Overlay`: a modal or a drawer, rendered on the server as a
native `<dialog data-ocms-overlay="<name>">` (top layer, inert background, focus kept inside, Esc closes the top one,
focus returned to the opener, page scroll locked, all closed on navigation). It takes no space where it is placed
(any region of a base page or a page's content).

- `Overlay` props: `variant: 'modal' | 'drawer'`, `side: 'left' | 'right' | 'top' | 'bottom'` (drawer only),
  `size: 'sm' | 'md' | 'lg' | 'xl' | 'full'`, `closeOnBackdrop` (default `true`), `showClose` (the × button,
  default `true`), `labelledBy: 'first-heading'`. Its style takes spacing, size, colors, border and radius.
- Each placement has a page-builder field `name` (`^[a-z][a-z0-9-]{0,31}$`, default: the block name in kebab case;
  a block cannot declare its own `name` field). Names must be unique on a rendered page (base + page); the editor warns
  about duplicates and the runtime uses the first.
- **Button actions.** A composed `Button` (and the library `Button` / `ButtonGroup` items) takes an optional `action`:

```ts
type ButtonAction =
  | { type: 'overlay'; op: 'open' | 'close' | 'toggle'; target?: string } // close without target: the overlay
                                                                           // containing the button, else the top one
  | { type: 'scroll'; target: string };                                    // element id, smooth scroll
```

  Without `action` a button is the same link as before (byte-identical output). With one it renders
  `<button type="button">` and `href` is ignored. Targets match the overlay name regex; scroll targets
  `^[A-Za-z][\w-]{0,63}$`, set with the `anchorId` prop of an element.
- Pages without an overlay or an action button ship no extra JavaScript: the renderer mounts the small
  `OverlayRouteWatcher` only where one is present.

**Client API** (`@opencloudcms/core/blocks/client`, `'use client'`, ESM and CJS, no browser globals at import):

| | |
|---|---|
| `openOverlay(name)`, `toggleOverlay(name)` | open / toggle the first `<dialog data-ocms-overlay="<name>">` of the page |
| `closeOverlay(name?)` | close it; without a name, the top-most open overlay |
| `closeAllOverlays()`, `isOverlayOpen(name)`, `subscribeOverlays(cb)` | store helpers (`subscribeOverlays` returns the unsubscribe) |
| `useOverlay(name)` | `{ open, close, toggle, isOpen }` in a client component |
| `<OverlayTrigger name op?>` | wraps one element (`children`) and runs `op` (default `open`) on click |
| `ActionButton` | the button the renderers use for `action` |

```tsx
'use client';
import { OverlayTrigger, useOverlay } from '@opencloudcms/core/blocks/client';

export function HeaderButtons() {
  const menu = useOverlay('menu-mobile');
  return (
    <>
      <button type="button" onClick={menu.toggle}>☰</button>
      <OverlayTrigger name="lien-he"><button type="button">Contact</button></OverlayTrigger>
    </>
  );
}
```

### Builder components

The Block Builder palette has an **Interactive** category (`Dropdown`, `Tooltip`, `Accordion`, `Tabs`, `Carousel`,
`Icon`) and a **Form** category (`Input`, `Textarea`, `Select`, `Combobox`, `Radio`, `Checkbox`, `Switch`). They are
ordinary composed nodes (`el`, `props`, `bind`, `showIf`, `children`, `style`); structure comes from the child
elements. Text props (labels, titles, placeholders, help, tooltip text) are bindable like Button labels, so page
editors can change them through block fields. Unknown props on these elements are rejected on save
(422 `invalid_block`).

| Element | Children | Props | Bindable |
|---|---|---|---|
| `Dropdown` | the panel content (no `Dropdown` at any depth, no `Overlay`, `Region`, `PageContent`) | `openOn`: `hover` \| `click` (default `hover`; touch always toggles on tap); `placement`: `bottom-start` \| `bottom-end` \| `bottom`; `display`: responsive `popover` \| `inline` (default `popover`; `inline` expands in the flow, for drawers); `triggerVariant`: a Button variant (default `ghost`); `chevron` (default `true`) | `label`, `href` (the label becomes a link and only the chevron toggles, so `href` needs `chevron: true`) |
| `Tooltip` | exactly one target (not a `Tooltip`, `Dropdown` or form control) | `side`: `top` \| `bottom` \| `left` \| `right` | `text` (plain, ≤ 200 characters) |
| `Accordion` | 1–30 `AccordionItem` | `single` (one open at a time), `defaultOpen`: `none` \| `first` | — |
| `AccordionItem` | content | — | `title` |
| `Tabs` | 1–12 `TabPanel` | `variant`: `underline` \| `pills`; `align`: `start` \| `center` \| `stretch` | — |
| `TabPanel` | content | — | `label` |
| `Carousel` | 1–20 slides (each child is a slide; not in a collection item) | `perView`: responsive 1–6; `gap`: spacing token; `arrows`, `dots` (default `true`); `loop`; `autoplay`: `'off'` or 3–10 seconds | — |
| `Icon` | none | `name`: one of `ICON_NAMES` (70 lucide names, from `@opencloudcms/schema`); `size`: `sm` \| `md` \| `lg` \| `xl` | `label` (empty = decorative) |
| `Input` | none | `name`; `type`: `text` \| `email` \| `tel` \| `number` \| `url` \| `password` \| `date`; `required`, `disabled`; `autocomplete` (an allow-listed token) | `label`, `placeholder`, `help` |
| `Textarea` | none | `name`; `rows` 2–12 (default 4); `required`, `disabled` | `label`, `placeholder`, `help` |
| `Select`, `Combobox` | none | `name`; `options`; `required`, `disabled`; `defaultValue` (one of the option values) | `label`, `placeholder`, `help` |
| `Radio` | none | `name`; `options`; `orientation`: `vertical` \| `horizontal`; `required`, `disabled`; `defaultValue` | `label` (the legend), `help` |
| `Checkbox` | none | `name`; `value` (default `on`); `defaultChecked`, `required`, `disabled` | `label`, `help` |
| `Switch` | none | `name`; `defaultChecked`, `disabled` | `label`, `help` |

- **Form controls are UI only: they do not submit.** There is no form element, action or server endpoint yet; the
  controls render native, labelled HTML with their `name` attributes so a later form phase can use them. `name`
  matches `^[A-Za-z][A-Za-z0-9_-]{0,63}$` (names may repeat). `options` is a static list of 1–100
  `{ value, label }` (`value` non-empty, ≤ 100 characters and unique; `label` a string or localized text).
- **Button icons:** a Button takes `icon` (an `ICON_NAMES` entry), `iconPosition: 'start' | 'end'` (default
  `start`) and `iconOnly` (the label becomes the `aria-label`; the label stays required).
- **Hover style:** `style.hover: { background?, color?, borderColor? }` (color values as in [Style](#style)) on `Box`,
  `Card` and `Button` only. The Style panel's "On hover" section edits it ("Show hover" previews it). A node without
  `hover` renders no new class or variable.
- **Clickable images and containers:** `Image`, `Box` and `Card` take a bindable `href` and an `action` (as on
  Button; `action` wins). With `href` the element renders as `<a>`, with `action` as `<button type="button">`, keeping
  its classes plus a focus ring. A clickable Box or Card may not contain interactive content at any depth (Button,
  clickable Image/Box/Card, Dropdown, Tooltip, Tabs, Accordion, Carousel, form controls, Slot); its accessible name
  is its text, or the optional `ariaLabel` prop. A clickable Image needs an alt (a constant empty alt is an issue; a
  missing one falls back to the block label). In a collection item, `href: { from: 'entryUrl' }` turns a whole card
  into one link to its entry.
- **Carousel collections:** `binding.layout: { kind: 'carousel', columns: 1–6 }` shows a list as a carousel
  (`columns` in view on desktop, 2 or 3 on tablet, 1.25 on mobile so the next card peeks); the page-editor layout
  field (`options.editorLayout`) then offers `carousel-<n>` besides `list` and `grid-<n>`.

**Rendering and no-JS behaviour.** Everything is in the server HTML (all tab panels, accordion bodies, slides and
dropdown panels), so content is indexed and readable before JavaScript loads.

| Element | HTML | Without JavaScript | With JavaScript (`@opencloudcms/core/blocks/client`) |
|---|---|---|---|
| Dropdown | trigger `<button aria-expanded aria-controls>` (plus `<a>` with `href`), panel `role="group"` | a `popover` panel opens on hover and keyboard focus (CSS); an `inline` one stays closed | tap/click toggles, a `popover` panel is shifted into the viewport (8 px margin), Esc closes and returns focus, ↑/↓/Home/End move in the panel, outside click, panel link click and navigation close it, closes with its overlay |
| Tooltip | wrapper + bubble `role="tooltip"`; `aria-describedby` on the target's first focusable element (or the wrapper gets `tabindex="0"`) | shows on hover and focus (CSS) | kept inside the viewport (8 px margin); Esc hides it until the pointer and focus leave; a target hidden by `showIf` renders no tooltip |
| Accordion | `<details>` / `<summary>` per item | native; `single` uses the `name` attribute where supported | `single` closes the other items |
| Tabs | `role="tablist"` of `role="tab"` buttons, every `role="tabpanel"` (all but the first `hidden`) | the first tab shows | ←/→/Home/End switch tabs (roving focus) |
| Carousel | `<section aria-roledescription="carousel">`, scroll-snap track, slides `role="group" aria-label="n of N"` | swipe and scroll | arrows, dots, autoplay (paused on hover, focus, a hidden tab and `prefers-reduced-motion`, with a Pause/Play button; Play resumes even with focus inside) |
| Icon | inline `<svg>` (only the curated set is bundled) | — | — |
| Input, Textarea, Select, Radio, Checkbox, Switch | `<label for>` + native control + help (`aria-describedby`); Radio is a `<fieldset>`/`<legend>`; Switch is a checkbox with `role="switch"`; without a label, `aria-label` is the placeholder, else the name | native | — |
| Combobox | a native `<select>` with the same name and options | native select | input `role="combobox"` + `role="listbox"`, filtered as you type (accent-insensitive) |

**Accessibility notes.** Every interactive element works with the keyboard (Tab, Enter/Space, Esc, arrows per the
ARIA pattern) and on touch, with the theme's focus ring. Give Icons that carry meaning a `label`, Switches a
`label`, and clickable Images a real `alt`. A hover Dropdown also opens on keyboard focus and on tap; with a bound
`href` its label navigates and the chevron button opens the panel. Autoplaying carousels pause themselves; keep
autoplay off when slides carry long text. A Tooltip holds help text, not essential content (it is hidden until hover
or focus). An `inline` Dropdown (drawers) needs JavaScript to open, as the drawer itself does.

**Client components.** `@opencloudcms/core/blocks/client` (`'use client'`, ESM and CJS, no browser globals at
import) exports the runtimes the renderer hydrates: `Dropdown`, `Tabs`, `Carousel`, `Combobox`, `AccordionSingle`,
`closeAllDropdowns()` (the route watcher calls it on navigation) and `filterOptions`. The same `Dropdown`, `Tabs`,
`Carousel` and `Combobox` are re-exported from `ui` as server-rendered shells for hand-written and ejected blocks.

**Builder.** Hidden parts are editable in the Block Builder canvas: a selected Dropdown or Tooltip shows its panel or
bubble, the selected TabPanel shows, accordion items render open and carousel slides sit side by side. `Accordion`
and `Tabs` get "Add item" / "Add tab" buttons (items and panels are not in the palette and reorder by drag inside
their parent). A **Templates** palette section inserts ready subtrees: *Nav menu (2 levels)*, *Mobile nav*
(`display: inline`), *FAQ*, *Product tabs*, *Banner carousel* (`autoplay: 5`) and *Contact form*, with constant
placeholder text in the admin's locale; bind any of it to block fields afterwards (a template adds no fields).
**Palette search** (Block Builder palette and Page builder block list) filters by translated label and English name,
ignoring case and accents; Enter inserts the first match, `/` or Ctrl/Cmd+K focuses the box, Esc clears it.

```ts
// examples/my-store/src/blocks/store-header/store-header.block.ts (excerpt): the Shop menu of the header
{ el: 'Dropdown',
  props: { openOn: 'hover', placement: 'bottom-start', display: { base: 'popover' }, triggerVariant: 'ghost', chevron: true },
  bind: { label: { from: 'field', name: 'nav2Label' }, href: { from: 'field', name: 'nav2Link' } },
  children: [{ el: 'Stack', props: { direction: 'vertical', gap: '1' }, children: [
    { el: 'Button', props: { variant: 'link', size: 'sm' },
      bind: { label: { from: 'field', name: 'shop1Label' }, href: { from: 'field', name: 'shop1Link' } },
      style: { color: 'brand:ink', hover: { color: 'brand:accent' } } },
    // … shop2, shop3
  ] }] }
```

### Collection lists and detail pages

- **`CollectionList`** (element; "Data" in the Block builder palette): `props: { key, apiId, filter?, sort?, limit?,
  layout?, emptyText?, urlPattern?, editor? }`; its children are the item template (`entry.*`, `entryUrl`), the rest
  of the block renders once. Each list adds a `b.entries` field named after its `key` (`list`, `list2`, … on drop;
  `<key>__layout` with `editor.layout`), resolved in the same batch as every other query. Limits: 4 lists per block,
  limit 1–50 (default 12), no Slot, Carousel, Overlay, regions or nested list in an item template, and none in a block
  with a collection binding.
- **Slug fields:** no `pattern` → the value is the `documentId` (read-only). `pattern` (`{field}` of a text, longText,
  number, email or taxonomy field, `{id}`, `{id6}`; legacy `from: 'x'` = `{x}`) → generated on create and when a
  source changes while the slug was never edited by hand; `slugify` removes accents (`đ` → `d`) and apostrophes
  (`don't` → `dont`), unifies compatibility forms (`ﬁ` → `fi`, full-width digits), `&` → `va` / `and`, cuts at a dash
  to `maxLength` (default 75; inside the last word when the last dash is in the first half). Unique per type and
  locale: generated duplicates get `-2`, `-3`…, a typed duplicate is 422 `slug_taken`, publishing re-checks (409
  `slug_taken`). An empty value (`''`) asks for the pattern again. Old values are kept; their format is only checked
  when they change.
  **Hooks:** a `beforeCreate` / `beforeUpdate` hook that sets a slug *without* a pattern (to anything but the
  `documentId` or the stored value) fails the write with 422 `slug_readonly`, like a client write — such a value is
  never silently dropped. A hook may set a *pattern* slug: it is checked like a typed value (format, `slug_taken`).
- **Detail pages:** `detailPage: { path: '/products/{slug}', slugField: 'slug' }` (or `'/posts/{id}'`), off by
  default, never on private types, no overlapping paths. One template page per type (`kind: 'detail'`,
  `detailApiId`, no path of its own; hidden from public page lists). `by-path` resolves exact page paths first, then
  detail patterns: published, non-private entries only (drafts in an authenticated preview), else 404. The response
  carries `routeEntry`; composed blocks with a `single` binding of that type and no picked entry render it.
  `GET /api/content/opencloudcmsPage/detail-paths` lists the usable detail paths (stamped as `_detailPaths` for
  `entryUrl`); `GET /api/admin/content-types/:apiId/status` reports `detailTemplate`, `misconfigured` and
  `duplicateSlugs`. The page editor previews a template with a chosen entry ("Preview entry"); website preview of a
  template opens `/__opencloudcms/preview?page=<id>&locale=<l>&path=<entry URL>`.

### Wiring (written by `opencloudcms init`)

| File | |
|---|---|
| `src/blocks/index.ts` | `export default defineBlocks([...coreBlocks, ...composedBlocks, …])` |
| `src/blocks/composed.ts` | `export const composedBlocks = [];` (managed by the Block Builder) |
| `src/app.module.ts` | `pages: { blocks: blockManifest(blocks) }` (Nest loads `@opencloudcms/core/blocks` as CommonJS) |
| `tsconfig.server.json` | `"jsx": "react-jsx"` (block files are TSX) |
| `app/(admin)/admin/AdminWithBlocks.tsx` | `'use client'` wrapper: `<AdminApp blocks={blocks} />`; `[[...slug]]/page.tsx` re-exports it |
| `app/(site)/[[...path]]/page.tsx` | `createCmsPage({ blocks })` from `@opencloudcms/core/blocks/next`: `default` = `Page`, `generateMetadata`, `dynamic = 'force-dynamic'` |
| `app/(site)/%5F_opencloudcms/preview/route.ts`, `…/preview/exit/route.ts` | `createPreviewRoute()`, `createPreviewExitRoute()`. Next treats folders starting with `_` as private; `%5F` keeps the URL `/__opencloudcms/preview` |
| `app/globals.css` | `@source "../node_modules/@opencloudcms/core/dist/blocks"; @source "../src/blocks";` |
| `src/theme.ts` | `defineTheme({ colors, palettes, activePalette })`, one palette (managed by Page builder > Theme, printed by `printThemeFile`) |
| `app/(site)/layout.tsx` | `<head><ThemeStyle theme={theme} /></head>` (from `@opencloudcms/core/blocks`: `:root{--ocms-color-<name>:…}` of the active palette); body `bg-(--ocms-color-surface) text-(--ocms-color-ink)` |

`createCmsPage` and `createPreviewRoute` call the API at `baseUrl` (default `http://127.0.0.1:${PORT ?? 4000}`). In
draft mode (and in the preview route) they forward the visitor's cookies, including the admin session, to `baseUrl`:
it must be this server itself (loopback or the site's own origin), never another host.

The renderer serves the page published at the request path in the default locale; a path without a page is
`notFound()`; `/` without a page shows a welcome page. A file route of `app/(site)` (e.g. `blog/page.tsx`) wins
over a page with the same path: `GET /api/admin/pages/shadowed` lists those paths (computed at boot) and the
editor warns about them.

### Preview

- In the editor: the canvas renders the blocks with draft data (iframe, same `globals.css`).
- On the website: "View on website" opens `/__opencloudcms/preview?page=<documentId>&locale=<locale>`. The route
  checks the admin session against the API (`content.read`), turns on Next draft mode, sets
  `opencloudcms_preview_locale` and redirects to the page path. In draft mode every catch-all page shows drafts
  (including the entries of data blocks) with a "Viewing draft · Exit" bar; the session is checked on every request
  and without it the published page is shown. There is no share token: someone without an admin account sees the
  published page. Responses are `Cache-Control: private, no-store`.
- Next marks its draft-mode cookie `Secure` in production, so the website preview needs https (or `localhost`).
- After signing in from a preview link you land on `/admin`, not back on the preview.

### API

| | |
|---|---|
| `/api/admin/content/opencloudcmsPage/**` | the usual content API (CRUD, publish, versions); fields `title`, `path`, `seo`, `content` (all localizable) |
| `GET /api/content/opencloudcmsPage/by-path?path=&locale=` | published page (public) |
| `GET /api/admin/content/opencloudcmsPage/by-path?path=&locale=` | draft page (`content.read`, `no-store`) |
| `GET /api/admin/pages/blocks-check` | `{ data, manifest }`: pages using blocks missing from `pages.blocks` |
| `GET /api/admin/pages/shadowed` | `{ data: string[] }`: page paths served by a file route of the website |
| `GET /api/admin/pages/bases` | `{ data }`: base page drafts (default locale), the default first (`content.read`) |
| `PUT /api/admin/pages/bases/default` | `{ documentId: string \| null }`: set or clear the default base page (`content.publish`) |
| `GET /api/admin/pages/bases/:id/usage` | `{ count, pages: { documentId, title, path }[] }`: pages the base frames |
| `GET /api/content/opencloudcmsPage/base?id=<documentId\|default>&locale=` | published base page (public); `/api/admin/…/base` for the draft |
| `GET /api/admin/blocks` | `{ editable, composedIndexWired, data, loadErrors }`: every block with `source` (`core`, `code`, `composed`), `usage` (pages using it) and `problems` |
| `GET` / `PUT` / `DELETE /api/admin/blocks/:name` | a composed block: `{ spec, file, usage, problems }`; save `{ spec, confirmBreaking? }`; delete (`?force=1` when used) |
| `POST /api/admin/blocks/:name/eject` | export as TSX: `{ file, importLine, files }` |
| `GET /api/content/assets?ids=` | public asset lookup (1–100 ids) used to render asset fields |

Blocks API (permission `settings.content-types`; writes only when the schema is editable, else 403 as in the Content
Type Builder): 422 `invalid_block` (`issues`), 422 `name_immutable`, 409 `block_name_taken`, 409 `not_composed` (core or
code block), 409 `block_in_use` (`issues: [{ path: [name], message: <pages> }]`; resend with `confirmBreaking: true`),
409 `composed_blocks_broken` (another block file does not load; nothing is written).

`path`: `/` or `/segment(/segment)*` with lowercase letters, digits and hyphens; unique per locale. Errors:
422 `invalid_path`, 422 `path_reserved` (`/_next`, `/admin`, `/api`, `/oauth2`, `/__opencloudcms`), 409
`unique_violation`, 409 `stale_draft` (the `If-Match` timestamp is not the current one; the check is per page
document, not per locale, so two people editing different locales of the same page get a conflict), 422 `unknown_block` on
publish (`issues: [{ path: [name], message: <count> }]`; send `{ "force": true }` to publish anyway). Unknown blocks
render nothing on the website (one WARN per name) and appear as a removable placeholder in the editor.
A page whose `content` has another `formatVersion` (needs migration) is read-only in the editor and renders an
empty body on the website (one WARN per page and locale).
`apiId` `opencloudcmsPage` is reserved, and so is `assets` (the public asset lookup `/api/content/assets`).

### Limits

- Puck is 0.x and pinned exactly; stored content carries `formatVersion` (the Puck minor) for data migrations.
- The website serves the default locale only; other locales can be edited, published and previewed.
- No caching: each request calls the API over loopback and resolves the data blocks.
- Data blocks do not populate references inside entries (they stay ids).
- The editor canvas draws the page inside its base page (default regions dimmed, replaced regions editable, hidden
  regions marked); a website header or footer written as code in `app/(site)/layout.tsx` is not shown there.
- Base pages: one level (no nested bases), no rules by path pattern.
- Adding or changing a block is a code change (and a deploy), also from the Block Builder: production needs a
  rebuild to see a new block. Building and publishing pages works in production.
- Composed blocks: fixed and editor filters are equality only, on indexed or unique fields (no `price > x`,
  `stock > 0`); the shared renderer has no arbitrary logic (export as TSX when you need it); a hand-edited block file
  the builder cannot load is reported, and saving other blocks is refused until it is fixed.

## i18n

One API, two entries. Server code (Nest, server components of the website) imports from `@opencloudcms/core`;
client components (`'use client'`) import from `@opencloudcms/core/admin`. A client component must never import
`@opencloudcms/core`: its main entry is the Nest module. In a server component Next resolves `@opencloudcms/core` with
the `react-server` condition to a small module that has only the functions below, so NestJS is not bundled
(no `serverExternalPackages` needed).

| | `@opencloudcms/core` | `@opencloudcms/core/admin` |
|---|---|---|
| `SUPPORTED_LOCALES` (`{ code, name }[]`, native names), `Locale`, `isLocale(v)` | ✓ | ✓ |
| `matchLocale(input)`: exact code, then language (`vi` → `vi-VN`), case-insensitive, `Accept-Language` with `q=`; otherwise `en-US` | ✓ | ✓ |
| `localizedText(value, locale, fallback?)`: string or `{ 'en-US': …, … }` → locale, then `en-US`, then `fallback` | ✓ | ✓ |
| `defineMessages({ 'en-US': {...}, 'vi-VN': {...} })`: typing helper, `en-US` required, others partial | ✓ | ✓ |
| `createTranslator(messages, locale)` → `t(key, vars?)`: locale → `en-US` → the key; `{name}` placeholders | ✓ | ✓ |
| `formatDateTime(value, locale, opts?)`, `formatNumber(value, locale, opts?)`: `Intl` wrappers | ✓ | ✓ |
| `useLocale()`, `useTranslator(messages)`, `useFormat()`: bound to the admin's current language | | ✓ |

```ts
// app/(site)/messages.ts
import { defineMessages } from '@opencloudcms/core';
export const messages = defineMessages({
  'en-US': { home: { title: 'Welcome, {name}' } },
  'vi-VN': { home: { title: 'Chào mừng, {name}' } },
});

// app/(site)/page.tsx (server component)
import { createTranslator } from '@opencloudcms/core';
import locales from '../../src/locales';
import { messages } from './messages';
const t = createTranslator(messages, locales.defaultLocale);
t('home.title', { name: 'Ann' });
```

Project strings are added next to the core's; they do not override the admin's own strings.

Everything under `app/` that runs on the server (server components, route handlers, server actions,
middleware) gets **only** this i18n API from `@opencloudcms/core` (the `react-server` condition; any other name is
`undefined` there) and needs the Node runtime, not Edge. The generated `app/(site)/messages.ts` is therefore
server-only: client components import `defineMessages` from `@opencloudcms/core/admin` instead.

Website languages: `GET /api/admin/locales` → `{ supported, locales, defaultLocale, editable, entryCounts }`;
`PUT /api/admin/locales` `{ locales, defaultLocale, confirmDisable? }` rewrites `src/locales.ts` (only with
`schemaEditable` and an existing `src/locales.ts`, else 403). Disabling a locale that still has entries
answers 409 `locale_has_entries` until it is listed in `confirmDisable`; its rows are kept, not deleted.
Content groups: `GET/PUT /api/admin/content-groups` rewrites `src/content-groups.ts`; removing a group still
used by a content type answers 409 `group_in_use`. Content APIs reject a `locale`/`fallback` that is not
enabled with 400 `locale_not_enabled`.

## Permissions and review workflow

Every `/api/admin/**` route checks a permission of the signed-in user (groups and `@RequirePermission` are
described in [`@opencloudcms/oauth2`](../oauth2/README.md#groups-and-permissions)); missing → 403 `forbidden`.

| Route | Permission |
|---|---|
| `GET /api/admin/meta`, `GET /api/admin/content-types(/:apiId)` | session only |
| `GET /api/admin/content/:apiId(/:documentId)`, `…/versions`, `GET /api/admin/assets`, `GET /api/admin/taxonomies(/:slug/terms)` | `content.read` |
| `POST /api/admin/content/:apiId` | `content.create` |
| `PATCH …/:documentId` | `content.update`; while In review also `content.publish`, else 409 `in_review_locked` |
| `POST /api/admin/assets`, `POST /api/admin/taxonomies/:slug/terms` | `content.update` |
| `DELETE …/:documentId` | `content.delete` |
| `POST …/publish`, `…/unpublish` | `review: true` type: `content.publish`; otherwise `content.update` or `content.publish` |
| `POST …/submit` | `content.submit` |
| `POST …/withdraw` | the submitter or `content.publish` |
| `POST …/reject`, `POST …/approve`, `GET /api/admin/workflow/pending-count` | `content.publish` |
| `POST/DELETE /api/admin/content-types…`, `POST …/plan`, `GET /api/admin/content-types/:apiId/status`, `/api/admin/content-groups`, `POST /api/admin/taxonomies` | `settings.content-types` |
| `/api/admin/locales` | `settings.languages` |

A content type with `review: true` keeps its review state in the core table `opencms_workflow` (one row per
document, all locales together; no row = clean draft):

| Endpoint | From → to |
|---|---|
| `POST /api/admin/content/:apiId/:documentId/submit` | Draft → In review |
| `POST …/withdraw` | In review → Draft |
| `POST …/reject` `{ note }` (1–1000 chars) | In review → Draft, `note` kept for the author until the next submit |
| `POST …/approve` | In review → published (row deleted); from any other state 409 `invalid_transition` |
| `POST …/publish` | direct publish by a `content.publish` holder, from Draft or In review (row deleted) |

Invalid transitions answer 409 `invalid_transition`; transitions lock the row, so of two concurrent approvals
one wins and the other gets 409. Draft entries carry `workflow: { state, submittedBy: { id, name } | null,
submittedAt, note } | null`. `GET /api/admin/content/:apiId?workflow=in_review` lists entries waiting for
review; `GET /api/admin/workflow/pending-count` → `{ count, byType }`. Publishing through `approve` runs the
same hooks as `publish`.

## Private content types

A type with `private: true` (and fields with `readOnly: true`) holds data the admin sees and the public never does:

- `GET /api/content/:apiId[/…]` answers exactly like an unknown apiId (404, same body), and so does the CORS
  preflight (404, no CORS headers). There is no public reference expansion.
- An entry has one row (`status = 'draft'`) and is never published: `publish`, `approve`, `unpublish`, `submit`,
  `withdraw` and `reject` answer 409 `private_type`.
- The admin API never writes `readOnly` fields: on create a non-empty value (not null, `''` or `[]`) is 422 `read_only` (with the paths); on
  update an unchanged value is ignored and a changed one is 422 `read_only`. This holds for every type.
- Page and block builder pickers leave private types out; a block bound to one resolves to nothing
  (`ContentFetcher.privateApiIds`) and the editor shows a warning.
- Server code writes entries with the injectable `PrivateEntriesService` (`create`, `update`, `get`, `list`,
  `remove`): it may write `readOnly` fields, runs the same validation and entry hooks, and each call has its own
  transaction. `opts.user` is optional (actor `system`; entries store no author).

Validation: a private type cannot have `review: true` or localizable fields, a public type cannot `reference` a
private one, and `private` can only be switched while the type has no entries. Private entries have no version
history. `GET /api/admin/content/:apiId/:documentId/files` lists the private files an entry owns
(`{ id, filename, size, mime }[]`).

```ts
// examples/my-store/src/content-types/order/order.schema.ts
defineContentType({
  apiId: 'order',
  private: true,
  fields: {
    code: f.text({ required: true, unique: true }),
    orderStatus: f.text({ required: true }),          // `status` is a reserved field name
    items: f.json({ readOnly: true }),
    total: f.money({ readOnly: true }),
    invoice: f.asset({ accept: ['application/pdf'] }), // a private file
  },
});

// a project module (examples/my-store/scripts/seed-orders.ts)
const orders = app.get(PrivateEntriesService);
await orders.create('order', {
  code: 'MS-1001', orderStatus: 'paid', items, total: { amount: 690000, currency: 'VND' },
  invoice: { buffer: pdf, filename: 'invoice-MS-1001.pdf', contentType: 'application/pdf' },
});
```

**Skip private types.** Core has no webhooks, search or sitemap today; whoever adds them (or any other code that
lists content types or entries for the public, such as a custom renderer or export) must skip private types
(`ContentRegistry.isPublic(apiId)`; `private: true` on the type in `/api/admin/content-types`).

**Custom fetchers.** A `ContentFetcher` that can read private entries (an admin or draft fetcher you pass to
`resolvePage` yourself) must implement `privateApiIds()`: without it the resolver cannot tell which types are private
and fails open, so a block bound to a private type would render its entries. The built-in `adminFetcher` implements
it; `publicFetcher` needs none (the public API answers 404 for private types). If `privateApiIds()` fails, the
resolver fetches no entries at all for that render.

### Private files

Asset fields of a private type store **private files** (`@opencloudcms/assets`, `visibility = 'private'`, core
migration `0008_private_assets`):

- Stored apart from public media: `local` keeps them in `assets.local.privateRoot` (default `private-assets` next
  to `assets.local.root`, never served by `/media`). On S3/GCS their keys start with `private/` and they go to
  `assets.s3.privateBucket` / `assets.gcs.privateBucket` when set, otherwise to the same bucket as public media. They
  have no URL, and never appear in the media library, folders or public asset pickers.
- **Sharing one S3/GCS bucket:** the provider sets no ACL, so a private file is exactly as readable as the bucket
  makes it. If the bucket (or a CDN in front of it) serves public reads, its policy **must deny public reads on
  `private/*`**, or set `privateBucket` to a bucket with no public access. S3: keep Block Public Access on for the
  private bucket, or add a deny to the shared bucket's policy, for example

  ```json
  {
    "Version": "2012-10-17",
    "Statement": [{
      "Sid": "DenyPublicReadOfPrivateFiles",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::my-media-bucket/private/*",
      "Condition": { "StringNotEquals": { "aws:PrincipalAccount": "123456789012" } }
    }]
  }
  ```

  (replace the bucket and account; the CMS's own credentials must still read the objects). GCS: a public grant to
  `allUsers` covers the whole bucket (IAM Conditions cannot narrow it to a prefix), so a GCS bucket that is public
  through IAM cannot keep `private/*` private; use `privateBucket` (no `allUsers`/`allAuthenticatedUsers` access,
  public access prevention enforced), or keep the shared bucket non-public and serve media through a CDN that only
  reads paths outside `private/`.
- Upload: `POST /api/admin/content/:apiId/assets` (multipart `file` + `field`, `content.update`) or a file value
  `{ buffer, filename, contentType }` passed to `PrivateEntriesService`. The size limit is the assets `maxBytes`; the
  type is sniffed from the bytes against the field's `accept` (the extension and declared type are not trusted). An
  upload no entry attaches is deleted after 24 h; deleting the entry deletes its files.
- Download: `GET /api/admin/assets/:id/file` streams the file to a signed-in user with `content.read`
  (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`). For a
  link that cannot send the session, `POST /api/admin/assets/:id/link` returns a signed URL (`?token=`, HMAC, 5
  minutes, bound to the asset and the user).
  Using the link checks no session or permission: the user id in the token only tells who made the link (for
  audit), so a link stays valid for up to 5 minutes after that user is removed or loses `content.read`.
- `AssetsService` (server code): `uploadPrivate(file, { ownerApiId, accept, uploadedBy? })`, `openPrivate(id)`
  (`{ asset, stream }`), `deletePrivate(id, { ownerDocumentId })` (deletes only while the file is still owned as the
  caller saw it; `null` = unattached; returns whether the row was deleted).

## Breaking changes

- `adminToken` and `OPENCLOUDCMS_ADMIN_TOKEN` are removed; `/api/admin/*` needs a signed-in session whose groups grant the matching permission (`content.*`, `settings.*`); `GET /api/admin/meta` and content type reads need only a session.
- CORS on the admin API is removed; use `cors.origins` for `/api/content/**`.
- Errors under `/api/**` are `{ "error": { "code", "message", "issues"? } }`.
- `OPENCLOUDCMS_INTERNAL_URL` is removed (the BFF calls `http://127.0.0.1:${PORT ?? 4000}`).
- The Nest app must be created with `bodyParser: false`.
- The admin is now Next modules and the old admin options and dev variable are replaced by `web` (migration steps in the changelog).
- Locale codes are `en-US`, `vi-VN`, `fr-FR`, `id-ID`; short codes (`en`) fail config validation. Content rows are migrated by the core migration `0002_region_locales`, applied by `opencloudcms migrate:up` (run by `start`) or `autoMigrate`.
- Roles became permission groups (tables renamed to `auth_groups`, `auth_user_groups`); routes are guarded with `@RequirePermission` (the role decorator is removed); creating a user needs `groupIds`. Details in the root `CHANGELOG.md`.

See the root `CHANGELOG.md`.
