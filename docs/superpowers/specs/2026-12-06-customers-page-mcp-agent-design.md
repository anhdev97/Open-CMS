# Customers admin page and MCP agent server — design

Date: 2026-12-06 · Status: draft · Branch: `feat/customers-page-mcp-agent` (from `main` 0646030)

## Intent

Two pieces shipped together, at the owner's request:

1. **Customers page.** Spec 2026-11-30 shipped customer sign-in and the admin customers API
   (`/api/admin/customers`: list with search, get, rename, disable/enable) but left the admin UI out ("API only this
   round"). Admins need to manage the customer list from the admin.
2. **AI agent for building sites on OpenCloudCMS ("direction A").** Developers already work with AI coding tools
   (Claude Code, Cursor, Claude Desktop). Like Payload's `@payloadcms/plugin-mcp`, OpenCloudCMS exposes a **Model
   Context Protocol (MCP) server inside the running app** so those tools can inspect and change the CMS through
   first-class operations instead of guessing at files and REST calls. Unlike Payload's plugin (content CRUD only),
   ours also exposes **schema building** (content types, blocks) in development, because building the site's structure
   is what the agent is for. The developer's own AI is the model; the CMS never calls an LLM and holds no LLM key.

A later "direction B" (a chat panel inside the admin for non-developers) will call the **same tool layer**; it is out of
scope here, but the tool layer is designed so it can be reused without an MCP transport.

## Goals

1. `/admin/customers`: list, search, page through customers; open one; rename; disable/enable — on the existing API.
2. `@opencloudcms/mcp`: an MCP server (Streamable HTTP) at `/api/mcp`. **Optional package**: a project gets it (and
   `@modelcontextprotocol/sdk`) only when it opts in — `init` asks (or `--mcp` / `--no-mcp`), or
   `pnpm add @opencloudcms/mcp` plus one import later. Projects that do not opt in install nothing MCP-related.
3. **Personal API keys** for admin users: created and revoked by the user on the Account page, shown once, stored
   hashed, optionally narrowed to a subset of the user's permissions, with an expiry. Accepted **only on `/api/mcp`**.
4. A **tool layer** (plain functions over core services, zod input schemas) that enforces the same permissions as the
   REST routes, acting as the key's user.
5. Tools for: project overview and guide, content types (read always; plan/apply/archive only when `schemaEditable`),
   blocks (same rule), entries and pages (draft writes, submit for review), taxonomies, customers (read; rename/disable).
6. Every write tool call is audited with the key id; keys show "last used".
7. `opencloudcms init` writes an `AGENTS.md` (architecture rules for AI tools, no dependency); when MCP is chosen (prompt or
   `--mcp`) it also adds the MCP package, its module import and an `.mcp.json.example`. `examples/my-store` uses MCP.

## Non-goals

- In-admin chat (direction B), any server-side LLM call, LLM keys.
- MCP OAuth authorization (dynamic client registration). API keys only; the 2026-11-30 spec fixed the client list and
  this spec keeps it.
- Tools that edit arbitrary files (hooks, extensions, React components). The developer's AI edits those files itself;
  `AGENTS.md` tells it how.
- Publishing, unpublishing, deleting entries, approving/rejecting, archiving data via the agent by default (see D5).
- Customers: create, delete, orders/private entries, created/last-sign-in dates, session list (need new API).
- Customer-realm keys (the agent always acts as an admin user).

## Anti-goals

- An agent that can do anything its user cannot do in the admin.
- A key that, if leaked, works on admin REST routes or survives the user being disabled.
- Schema changes in production through the agent (decision 8 of the architecture: builder is dev-only).

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | MCP over **Streamable HTTP** at `/api/mcp` inside the Nest app, using `@modelcontextprotocol/sdk`; stateless mode (no session id) | Same as Payload; one process; works for local and remote clients |
| D2 | Two levels of opt-in. Install: the project depends on `@opencloudcms/mcp` and imports `McpModule.forRoot()` only if it chose MCP. Runtime: when installed, `/api/mcp` is on when `schemaEditable`, off otherwise; `OPENCLOUDCMS_MCP=1|0` overrides | No MCP library in projects that do not want it; production must still choose to expose it |
| D3 | Auth by **personal API keys** `occ_<prefix>_<secret>`; table `auth_api_keys` (migration `oauth2_0005_api_keys`); SHA-256 of secret stored; key accepted only on `/api/mcp` | No key system exists; keeps admin REST surface unchanged |
| D4 | Effective permissions = user's current permissions ∩ key's `permissions` (null = all of the user's); recomputed per request; disabled user or revoked/expired key → 401 | Key never exceeds the user; disabling the user kills the key |
| D5 | Content writes are **draft-only**; tools `publish_entry` / `delete_entry` exist only when the key has `allowPublish` / `allowDelete` (off by default) **and** the permission | Agent mistakes stay reversible by default |
| D6 | Schema tools are listed only when `schemaEditable`; `apply_content_type_change` requires the `planHash` returned by `plan_content_type_change` for the same definition | Forces the preview step the admin UI already has; a stale plan is refused |
| D7 | Tool layer in `@opencloudcms/core` (`src/agent/tools/*`, zod only — core gains **no** new dependency). Transport in new package `@opencloudcms/mcp`, which depends on `@opencloudcms/core` (peer) and `@modelcontextprotocol/sdk`; core never imports it. The project imports `McpModule.forRoot()` in its `app.module.ts` next to `OpenCloudCmsModule.forRoot()`; `McpModule` injects core's `AgentToolRegistry` and `OPENCLOUDCMS_OPTIONS` | Library installed only on opt-in (owner's request); direction B reuses the tools without MCP; no package cycle |
| D8 | Customers page is a top-level sidebar item (not under Settings), permission `customers.read` | It is operational data, not configuration |
| D9 | Schema changes that **archive** (a `removeId`, or a definition that drops a field/type) need the key's `allowDelete`, in addition to D6. `apply_content_type_change` inspects the plan and refuses with `archive_not_allowed` | Archiving renames tables/columns; treated like deletion (builder's call, can be relaxed) |
| D10 | The guide text is a canonical `AGENTS.md` shipped inside `@opencloudcms/core` (`agent/guide.md`); `get_guide` serves the bundled copy; the CLI init template and `examples/my-store` write a copy the project may edit | Works in production where project files may not be deployed; no CLI↔core import |
| D11 | `init` gets an **optional-features mechanism**: each feature is declared once (key, question, default, flag, what it adds); `init` asks for every feature not given by a flag when stdin/stdout are a TTY, and uses the defaults otherwise (CI, `--yes`). MCP is the first feature, default **No** | Owner asked for a prompt *and* flags; later options (assets provider, storefront…) plug into the same list |

## Part 1 — Customers page

### Navigation and route
- Sidebar: item "Customers" (`nav.customers`, `UsersRoundIcon`), shown with `customers.read`, placed after the Page
  builder group and before Settings. Route `/customers` in `router/match.ts`; no permission → existing Forbidden page.

### List
- `PageHeader` title "Customers", description with the total (`meta.total`).
- Search input (debounced 300 ms) → `q`; kept in the URL (`?q=&page=`) so reload and back keep state.
- `Table`: Name (or "—"), Identifiers (each `value` with a check icon when `verified`, phone first), Status
  (`StatusBadge active|disabled`), Password (Yes/No).
- Pagination: 50 per page, previous/next and page numbers from `meta.total`.
- Empty states: no customers at all → `EmptyState` with a link to Settings > Customer sign-in (shown only with
  `settings.customer-auth`); search with no result → "No customer matches".
- Errors through `ErrorAlert`.

### Detail
- Clicking a row opens a right `Sheet` (`/customers?id=<uuid>` in the URL) loading `GET /api/admin/customers/:id`.
- Shows id (copy button), name, identifiers with verified badge, status, password yes/no.
- With `customers.manage`: name field + Save (`PATCH {name}`; empty → null); Disable/Enable button; Disable goes
  through `ConfirmDialog` ("The customer will be signed out on every device."). After a change: toast, row updated in
  place. Without `customers.manage`: read-only.
- 404 → sheet shows "Customer not found" and closes the `id` query on dismiss.

### Code
- `admin/src/lib/customers.ts`: `listCustomers({q,limit,offset})`, `getCustomer(id)`, `updateCustomer(id, patch)`;
  pure `customerActions(c, permissions) → { canEdit, canDisable, canEnable }`.
- `admin/src/pages/Customers.tsx`; i18n keys in all four message files (`en-US`, `vi-VN`, `fr-FR`, `id-ID`).
- No server change.

## Part 2 — API keys (`@opencloudcms/oauth2`)

### Table `auth_api_keys`
`id uuid pk`, `user_id uuid fk auth_users on delete cascade`, `name text (1–100)`, `prefix text unique (8 chars)`,
`secret_hash text`, `permissions text[] null`, `allow_publish bool default false`, `allow_delete bool default false`,
`expires_at timestamptz null`, `last_used_at timestamptz null`, `created_at`, `revoked_at timestamptz null`.

### Key format and check
- `occ_<prefix>_<secret>`, secret 32 random bytes base64url. Lookup by prefix, constant-time compare of SHA-256.
- `ApiKeyAuthenticator.authenticate(req)`: `Authorization: Bearer occ_…` → load key (not revoked, not expired) →
  load user (active) → compute permissions (D4) → attach `request.user` (with `permissions` narrowed) and
  `request.apiKey = { id, allowPublish, allowDelete }`. Touch `last_used_at` at most once per 60 s.
- `AuthGuard`: for routes marked `@ApiKeyAuth()` (only the MCP controller), use `ApiKeyAuthenticator` instead of the
  session; skip the Origin check when there is no `Origin` header, and refuse a present `Origin` that is not
  `publicUrl` (DNS-rebinding guard required by the MCP spec). Every other route ignores API keys (a bearer `occ_` on
  `/api/admin/**` → 401 as today).
- Errors: `unauthenticated` 401 (bad/expired/revoked key, disabled user) — same body for all.

### API (session only, never API key)
- `GET /api/auth/api-keys` → own keys (no secret): `id, name, prefix, permissions, allowPublish, allowDelete,
  expiresAt, lastUsedAt, createdAt, revokedAt`.
- `POST /api/auth/api-keys` `{ name, permissions?: Permission[], allowPublish?, allowDelete?, expiresInDays?:
  7|30|90|365|null }` → `201 { ...key, token }` (token shown once). `permissions` must be ⊆ the user's current
  permissions (`422 validation_failed` otherwise). Default expiry 90 days.
- `DELETE /api/auth/api-keys/:id` → revoke own key (`204`).
- `GET /api/admin/api-keys` + `DELETE /api/admin/api-keys/:id` with `settings.users`: list and revoke anyone's keys.
- Disabling or deleting a user revokes their keys (cascade / `revokeAll`).
- Audit types: `api_key.created`, `api_key.revoked`.
- Rate limit: create 10/hour per user.

### Admin UI
- Account page: section "API keys" — table (name, prefix `occ_ab12cd34…`, permissions summary, expires, last used,
  Revoke), "New key" dialog (name, permission checkboxes limited to own, allow publish / allow delete switches,
  expiry select). After create: dialog shows the token once with Copy and a ready `.mcp.json` snippet.
- Settings > Users: per-user "API keys" count with a revoke-all action (`settings.users`).

## Part 3 — Tool layer (`@opencloudcms/core`, `src/agent`)

```ts
interface AgentTool<I extends z.ZodTypeAny> {
  name: string;               // snake_case
  description: string;        // written for the model
  input: I;
  permissions: Permission[];  // all required
  requires?: { schemaEditable?: true; allowPublish?: true; allowDelete?: true };
  write: boolean;             // audited
  run(input: z.infer<I>, ctx: AgentContext): Promise<unknown>; // JSON-serialisable
}
interface AgentContext { user: RequestUser; apiKey?: { id; allowPublish; allowDelete }; requestId: string }
```

- `AgentToolRegistry.available(ctx)` filters by permissions and `requires` — the model only sees tools it may call.
  `call(name, input, ctx)` re-checks, validates input with zod (`422`-style tool error listing issues), runs, audits
  writes (`agent.tool_call` with `{ tool, apiKeyId, target ids }`, never full payloads).
- Tools call services directly (`EntriesService`, `SchemaBuilderService`, `ContentRegistry`, block and taxonomy
  services, `CustomerService` + `CustomerSessionsRevoker`) with `actor: { kind: 'admin', id: user.id }`, and run the
  same checks as the REST controllers (workflow rules, page `access`, base-page rules). Where a controller holds logic
  a tool needs, move it into the service rather than duplicate it.
- Errors returned as MCP tool errors `{ code, message, issues? }` using existing codes.

### Tool list (v1)

| Tool | Needs | Notes |
|---|---|---|
| `get_overview` | session | schemaEditable, locales, default locale, groups, content types (apiId, displayName, kind, field count), block names, enabled tools |
| `get_guide` | session | Markdown guide (same text as `AGENTS.md`) |
| `list_content_types` / `get_content_type` | session | full definition |
| `plan_content_type_change` | settings.content-types, schemaEditable | `{ definition? , removeId? }` → diff, SQL preview, generated files, `planHash` |
| `apply_content_type_change` | same (+ key `allowDelete` when the plan archives, D9) | `{ definition?, removeId?, planHash }`; hash mismatch → `plan_stale`; archive without `allowDelete` → `archive_not_allowed` |
| `new_ids` | settings.content-types, schemaEditable | fresh `ct_`/`fld_` ids |
| `list_blocks` / `get_block` | settings.content-types | |
| `save_block` / `delete_block` | settings.content-types, schemaEditable | |
| `list_taxonomies` / `list_terms` | content.read | |
| `create_term` | content.update | |
| `list_entries` | content.read | draft or published, filter/sort/locale/limit/offset as REST |
| `get_entry` / `get_entry_versions` | content.read | |
| `create_entry` | content.create | draft; locale optional |
| `update_entry` | content.update | draft only |
| `submit_entry` | content.submit | workflow submit |
| `publish_entry` | content.publish + key `allowPublish` | |
| `delete_entry` | content.delete + key `allowDelete` | |
| `get_page_by_path` / `list_base_pages` / `check_page_blocks` | content.read | pages are `opencloudcmsPage` entries; create/update via entry tools |
| `list_customers` / `get_customer` | customers.read | |
| `update_customer` | customers.manage | name, status; disable revokes sessions |

## Part 4 — MCP transport (`@opencloudcms/mcp`)

- Package: `@opencloudcms/mcp`, deps `@modelcontextprotocol/sdk`; peer deps `@opencloudcms/core`, `@nestjs/common`,
  `@nestjs/core`. Core exports `AgentToolRegistry`, `AgentContext` and the API key decorator re-export it needs.
- Wiring (project `app.module.ts`): `imports: [OpenCloudCmsModule.forRoot({...}), McpModule.forRoot({ enabled? })]`.
  `enabled` resolves as: option → env `OPENCLOUDCMS_MCP` → core's `schemaEditable`. When disabled the module registers
  no route (`/api/mcp` → 404) and logs nothing.
- `McpModule` registers a controller marked `@ApiKeyAuth()` on `POST /api/mcp` (and `GET`/`DELETE` answered `405` in stateless mode).
- Each request builds an `McpServer` (server info `opencloudcms`, version from package) whose tools come from
  `AgentToolRegistry.available(ctx)`; zod schemas converted with the SDK's helpers; results returned as JSON text
  content plus `structuredContent`.
- Resource `opencloudcms://guide` = the guide; prompt `build_site` (short instruction to start from
  `get_overview`).
- Request body limit 1 MB; per-key rate limit 120 tool calls/minute (`RateLimiter`), `429` as tool error.
- Boot log: `MCP server at <publicUrl>/api/mcp (API key required)` when enabled.

## Part 5 — Docs and templates
- **Optional features in `init` (D11).** `packages/cli/src/init/features.ts`:
  ```ts
  interface InitFeature {
    key: string;                       // 'mcp'
    question: string;                  // 'Enable the AI agent server (MCP) for Claude Code / Cursor?'
    default: boolean;                  // false
    flag: string;                      // '--mcp' (commander also gets '--no-mcp')
    apply(ctx: FeatureContext): void;  // adds deps, files, app.module imports, next-steps lines
  }
  export const INIT_FEATURES: InitFeature[] = [mcpFeature];
  ```
  - Resolution per feature: flag (`--mcp` / `--no-mcp`) → answer to the prompt (only when `process.stdin.isTTY &&
    process.stdout.isTTY` and not `--yes`) → `default`.
  - Prompt: yes/no with Node's built-in `readline/promises` (no new dependency), `[y/N]` showing the default; empty
    answer = default; Ctrl+C aborts init before any file is written. All questions are asked first, then files are
    written.
  - `runInit(dir, { features?: Record<string, boolean> })`: the command resolves answers and passes them in, so
    `runInit` stays pure and testable; tests inject a fake prompt.
  - Next-steps output lists the features chosen and the flag to get the same result non-interactively.
- `mcp` feature (`--mcp`, or "yes" to the question): adds
  `@opencloudcms/mcp` to `package.json` (or links it with `--link`), the `McpModule.forRoot()` import in
  `src/app.module.ts`, `.mcp.json.example`, and an MCP block in the next-steps output (create a key on the Account
  page, copy the snippet). When not chosen: none of these, and `package.json` has no MCP dependency.
- Existing projects: `packages/mcp/README.md` gives the two manual steps (`add` the package, add the import).
- `AGENTS.md` (written by every `init`, whether or not MCP is chosen, since it needs no library; also in
  `examples/my-store`): schema-as-code rules, never write DDL or edit
  `migrations/` / `src/generated/` by hand, use the MCP tools for content types and entries, where hooks and
  extensions live, test commands. Same text served by `get_guide`.
- `.mcp.json.example`: `{ "mcpServers": { "opencloudcms": { "type": "http", "url": "http://localhost:3000/api/mcp",
  "headers": { "Authorization": "Bearer ${OPENCLOUDCMS_API_KEY}" } } } }`.
- `packages/mcp/README.md`, `CHANGELOG.md` entry, oauth2 README section "API keys".

## Testing
- Unit: key format/parse; permission intersection; `customerActions`; registry filtering by permissions/requires;
  planHash stability.
- Integration (Postgres): migration up/down; create key → token works on `/api/mcp`, fails on `/api/admin/content`;
  revoked/expired key and disabled user → 401; `permissions` ⊄ user → 422; narrowing removes tools from
  `tools/list`; `create_entry` writes a draft with `actor.kind = 'admin'`; `publish_entry` absent without
  `allowPublish`; schema tools absent when `schemaEditable=false`; `apply` with stale `planHash` → `plan_stale`; removing a field without `allowDelete` →
  `archive_not_allowed`;
  `update_customer` disable revokes sessions; Origin mismatch → 403; audit rows written.
- CLI: feature resolution (flag beats prompt; no TTY or `--yes` → default without asking; empty answer → default;
  abort writes nothing) with an injected prompt; `init` with MCP off → no `@opencloudcms/mcp` in `package.json`, no import, no `.mcp.json.example`, but
  `AGENTS.md` present; with MCP on → all three present and the generated project typechecks.
- E2E: MCP SDK client against a test app: initialize → tools/list → create content type via plan/apply → create entry
  → list entries.
- Admin: build + typecheck; customers page tests for URL state and actions helper.

## Left to the builder
- Exact tool descriptions and output shapes (keep them compact; prefer ids + summaries over full entries in lists).
- Whether `GET /api/mcp` returns 405 or an SSE stream (stateless 405 is fine).
- Layout details of the Customers sheet and the API key dialog, following `DESIGN.md`.
