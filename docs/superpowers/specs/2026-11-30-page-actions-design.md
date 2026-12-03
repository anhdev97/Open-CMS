# Page actions: button and form events handled in code — design

Date: 2026-11-30 (revised 2026-12-01) · Status: draft · Branch: `feat/customer-auth-hooks` (builds on
`2026-11-30-customer-auth-hooks-design.md` for `requireCustomer`, sign-in and sign-out, and on
`2026-12-01-storefront-client-sdk-design.md`, whose `@opencloudcms/client` hosts the client half)

**Revision 2026-12-01:** the user wants coders to handle the events; admins only pick an action and fill its params.
Admin-configured effects and confirm texts are dropped. The client half (`defineActionClient`, `ActionRunner`, `ui`,
`useAction`) moves into `@opencloudcms/client`.

## Intent

Pages built in the page builder can only do UI things on click today: a Button / Image / Box / Card `action` is
`overlay` (open/close/toggle) or `scroll` (`schema/src/actions.ts`), run by `ActionButton.tsx` in the browser. Form
controls (Input, Select, Checkbox…) render but nothing submits them (the builder-components spec deferred it). So a
storefront page cannot sign a customer in or out, place an order, or send a contact form.

The user wants **developers to define actions and handle their events in code**; **admins attach an action to a
button or form in the builder and fill its params**, nothing more. A click or a form submit then runs the action through a **lifecycle with hooks**: checks before it runs,
the server work, and what happens on success or error. Sign-in, sign-out and form submission are handled the same
way. Pages also get a lifecycle step before render (require a signed-in customer, or code that redirects / 404s).

Chosen approach (A): actions run on the **Nest server** through one endpoint; their **client lifecycle** runs in the
browser. Each action is two halves, because one file cannot hold server code and browser code (Next would bundle the
server half into the page).

Test target in `examples/my-store`: on a product detail page a "Mua ngay" button runs `place-order` with the product
bound from the entry; signed out, it sends the shopper to `/account/login?returnTo=<this page>`; signed in, its client hook asks
for confirmation, creates the order and navigates to `/account/orders/<code>`. A contact form (Form element with
name/email/message) runs `contact-submit`, shows field errors from the server next to the fields, resets and toasts
on success. The header's sign-in / account / sign-out entry is the SDK-based `HeaderAccount` block (storefront SDK plan, Task 8); the built-in `sign-in` / `sign-out` actions remain available for buttons placed elsewhere. `/account` is set to "Requires sign-in".
The mobile app can call the same actions with a bearer token.

## Goals

1. **Server half: `defineAction`** (`@opencloudcms/core`), files `src/actions/<name>.action.ts`, collected in
   `src/actions/index.ts` and passed as `OpenCloudCmsModule.forRoot({ actions })`:
   ```ts
   export default defineAction('place-order', {
     label: { 'en-US': 'Place order', 'vi-VN': 'Đặt hàng' },
     params: { productId: p.entryRef('product'), qty: p.number({ default: 1 }) }, // set by the admin in the builder
     input: z.object({ note: z.string().max(500).optional() }),                    // form data; omit = no form
     requireCustomer: true,
     rateLimit: { perCustomer: 10, perIp: 30, windowSec: 60 },                    // optional
     run: async ({ params, input }, ctx) => ({ code: (await ctx.private.create('order', {...})).code }),
   });
   ```
   - `ctx = { customer | null, locale, ip, userAgent, db, entries, private, page: { documentId, path } | null }`.
     `ctx.private` / `ctx.entries` are `PrivateEntriesService` / `EntriesService` bound to the actor (the customer
     or `system`), so entry hooks see `ctx.actor`.
   - `run` may throw `ActionError(code, message, issues?)` → `422 { error: { code, message, issues } }`; `issues`
     with `path: ['input', '<field name>']` are shown next to that form field. Other throws → `500 action_failed`
     (logged, message not leaked).
   - Returns JSON-serializable `result` (≤ 64 KB).
2. **Param kinds** (`p.*`), what the admin fills in the builder: `text`, `number`, `boolean`, `select(options)`,
   `entryRef(apiId)` (picker, or bound to the current entry in a detail template / collection item), `overlay`
   (name), `url`. Params are stored in the page and sent by the browser, so the server **re-validates them as
   untrusted input** (anti-goal 1).
3. **One endpoint:** `POST /api/actions/:name` body `{ params, input, page?: { documentId, locale } }` →
   `200 { ok: true, result }`. Auth: `@Public()` plus, when `requireCustomer`, the customer guard of the customer-auth
   design (cookie `oc_customer` or bearer); without it the customer is still resolved when present. Origin check on
   cookie requests; CORS scope "Customer API & sign-in" covers `/api/actions/**`. Unknown action → `404
   unknown_action`. Not signed in → `401 unauthenticated` with `{ signIn: '/account/login' }`.
4. **Action manifest** *(my call, from the review)*: action files hold server code, so the browser never imports
   them. The server builds the manifest from the definitions (name, label, params descriptors, `hasInput`,
   `requireCustomer`, `previewSafe`; nothing secret) and serves it at public `GET /api/actions/manifest`
   (`Cache-Control: public, max-age=60`). The admin builder and the client runner both read it there.
   Publishing a page that uses an unknown action → `422 unknown_action` (unless `force`, as for unknown blocks).
5. **`ButtonAction` gains `run`:**
   ```ts
   | { type: 'run'; name: string; params?: Record<string, ParamValue> }
   ```
   No admin-configured effects or confirm texts: what happens on success/error is code (goal 7) or the default
   behaviour (goal 8). Allowed on everything that takes `action` today (Button,
   Image, Box, Card, `b.action()` fields) and on the new `Form` element.
6. **`Form` element** (block builder): a container whose descendants' form controls are collected by `name`. Props:
   `action` (`run` only, required), `resetOnSuccess` (default true). Button gets `submit: boolean` (only valid inside
   a Form; a submit Button has no `href`/`action`). A Form may not contain a Form. Input values are typed: `number`
   inputs → number, Checkbox → boolean (or its `value`), Switch → boolean, multiple same-name controls → array, empty
   → omitted. Native constraints (`required`, `type=email`, `minLength`) run first.
7. **Client half: `defineActionClient`** (optional, from `@opencloudcms/client`), files
   `src/actions/<name>.client.ts`, collected in a `'use client'` module and mounted once:
   `<OpenCloudCmsProvider actions={clientActions}>` in the site layout. Coders can also trigger actions from their
   own components with `useAction(name)` (same lifecycle and hooks).
   ```ts
   export default defineActionClient('place-order', {
     beforeRun: async (req, ui) => (await ui.confirm('Xác nhận đặt hàng?')) ? req : false, // false cancels
     onSuccess: (res, ui) => ui.navigate(`/account/orders/${res.code}`),                 // replaces the default
     onError: (err, ui) => (err.code === 'out_of_stock' ? ui.toast('Hết hàng') : ui.defaultBehaviour()),
   });
   ```
   `ui`: `navigate`, `toast`, `confirm`, `openOverlay`, `closeOverlay`, `resetForm`, `refresh`, `setFieldErrors`,
   `defaultBehaviour()` (runs the default of goal 8 step 8). `ActionRunner` and `ui` live in `@opencloudcms/client`;
   `core/blocks` renders triggers and delegates to it (overlay ops go through the existing overlay store).
8. **Lifecycle, in order** (one `ActionRunner` for buttons and forms):
   1. *trigger* — click, or form submit (native validation passed);
   2. *collect* — `req = { name, params, input, page }`;
   3. *auth gate* — for an action with `requireCustomer` (from the manifest): the runner asks
      `GET /api/customer/auth/me` once per page view (lazily, on the first such trigger; cached, refreshed after
      sign-in/out actions; this is the SDK's `useCustomer` state). No session → navigate to the sign-in page with
      `returnTo` (or open the overlay `sign-in` when the page has one). A `401` from the server at step 6 does the
      same (session expired meanwhile). The sign-in path comes from `<OpenCloudCmsProvider signInPath>` (default `/account/login`, the storefront `loginPath`);
   4. *beforeRun* (client hook) — may change `req` or cancel;
   5. *pending* — trigger disabled, `aria-busy`, double click/submit ignored; `POST /api/actions/:name`;
   6. server: guard → rate limit → validate params + input → `run`;
   7. *onSuccess* (client hook, else the default: forms reset when `resetOnSuccess` and show a generic success
      toast; buttons do nothing) / *onError* (client hook, else the default: field errors next to fields + an error
      toast with `errorMessage(err)`);
   8. *settled* — trigger enabled again.
   Each phase also dispatches a DOM event `opencloudcms:action` (`detail: { name, phase, ok?, code? }`) on the
   trigger (bubbling), for analytics without touching action code.
9. **Built-in actions**, same mechanism, always present: `sign-in` (client-only: navigate to the sign-in page with
   `returnTo`), `sign-out` (server: ends the customer session as `POST /api/customer/auth/logout`, then navigates to `/`
   unless a client hook says otherwise), `navigate-back`. Projects may not redefine built-in names.
10. **Page lifecycle.**
    - Page setting **Access**: `public` (default) or `customer` ("Requires sign-in"), stored in a new shared (not
      localizable) page field `access`. Allowed on standard pages and detail templates; a base page with `customer`
      is refused (`422 base_page_access`). *(my calls, from the review)*
    - Loading *(my call)*: `createCmsPage` forwards the visitor's `oc_customer` cookie to the loopback API (as it
      forwards the admin cookie in draft mode). The public by-path lookup answers a `customer` page to a request
      without a valid customer session with `{ access: 'customer' }` and **no content**; Next then redirects to the
      sign-in page with `returnTo`. With a valid session the page comes back whole. This reveals that a page exists
      at that path, which is accepted (account pages are not secret). Such answers are `no-store` and `Vary: Cookie`.
      Collection/list endpoints never return `customer` pages' content.
    - `definePageHooks({ beforeRender })` passed to `createCmsPage({ pageHooks })`:
      `beforeRender({ path, locale, page, entry?, customer }) → void | { redirect: string } | { notFound: true }`,
      runs **after** the Access check (so `customer` is set on `customer` pages) and after the detail entry is
      resolved, for every published page render; not run in the editor.
11. **Editor and preview.** In the page editor, triggers do not run (a tooltip shows "Runs <label>"). In draft preview,
    actions run for real only when the action sets `previewSafe: true`; otherwise the runner shows a toast
    "Actions are disabled in preview". The builder shows the action's param fields from the manifest and validates
    them (required params, `entryRef` type).
12. **my-store example.** `place-order` (server + client halves), `contact-submit` (server only, stores a private
    `contact-message` entry, default behaviour only), `/account/welcome` (a CMS page) with Access
    `customer` (as built: the example's `/account` is a hand-written Next route, which a CMS page at the same path
    cannot shadow, so the gated CMS page lives at `/account/welcome`), and a `pageHooks` example: the product detail template answers 404 for a product whose `active` is
    false. Order pages (`/account/orders/[code]`) are hand-written Next routes in the example (orders are private and
    per customer, so no CMS page serves them); they read the order through a `GET /api/store/orders/:code` route.

## Non-goals

- Forms that work without JavaScript (the runner needs JS; the Form renders a plain `<form>` that does nothing
  without it, with a `<noscript>` hint).
- A generic "store form submissions" feature or a form-submissions admin page (an action does that in code).
- File upload inputs in forms.
- Admin-configured success/error effects and confirm texts; visual flow editors / chaining actions in the builder
  (one action per trigger; code does the rest).
- Page lifecycle hooks on the client (mount/unmount) and per-block lifecycle hooks.
- Next.js Server Actions.

## Anti-goals

- Trusting params from the browser: an action that would let a shopper change a stored price, owner or status by
  editing the request. `run` always receives validated params and must re-read authoritative data (the example
  recomputes price from the product).
- Server code reaching the browser bundle (secrets, DB) through the client half.
- Double orders from double clicks or retries (pending state blocks re-trigger; `place-order` example uses an
  idempotency key from the runner, `req.id`, checked server-side).
- An action endpoint that admin sessions can drive as customers, or that runs a `requireCustomer` action without a
  customer.
- Breaking existing buttons: stored `overlay` / `scroll` actions render and behave byte-identically.

## Constraints

- **Build order** *(my call)*: the customer-auth design, then the storefront SDK, are implemented first (guard, `@CurrentCustomer`, CORS
  scopes, `PrivateEntriesService` actor); this design is planned on its interfaces as written there.

- `ButtonAction` lives in `@opencloudcms/schema` (shared by admin, blocks and server); `validateButtonAction` extends
  to `run` with a manifest-aware check where the manifest is known (builder, publish) and a shape-only check elsewhere.
- Rendering is Puck RSC (`createCmsPage`); the runner is a client component (`ActionButton` grows into it), so
  triggers stay server-rendered markup with a small client island.
- The customer session/guard, CORS and rate limiter come from the customer-auth design.
- Every request carries an idempotency id `req.id` (UUID from the runner); the server exposes it as `ctx.requestId`.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Action registry on Nest (`POST /api/actions/:name`), client lifecycle hooks in the browser (via `@opencloudcms/client`). | Two halves per action; one endpoint serves site, other domains and mobile, and reuses guards, CORS and entry hooks. |
| B | Next.js Server Actions. | Least boilerplate and end-to-end types; tied to Next, unreachable from mobile, bypasses the Nest guards and hooks. |
| C | Client-only handlers calling any API. | Most flexible; every action re-implements fetch/errors, and business logic drifts into the browser. |

## Left to the builder

- Where the runner fetches "am I signed in" for the auth gate (a cached `GET /api/customer/auth/me` per page load is
  fine), and the toast UI (follow the theme).
- Exact `p.*` descriptor format in the manifest and the builder field components for each param kind.
- How `entryRef` binds to the current entry in detail templates / collection items (reuse the binding of
  `entryUrl`).
- Message texts (the SDK's `errorMessage` plus `SITE_MESSAGES` for en-US / vi-VN).
- README sections (actions, Form element, page Access and `pageHooks`), CHANGELOG.
