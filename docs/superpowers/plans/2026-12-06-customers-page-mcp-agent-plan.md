# Customers Page and MCP Agent Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship an admin Customers page on the existing customers API, personal API keys, an agent tool layer in core, an optional `@opencloudcms/mcp` package serving it at `/api/mcp`, and an `init` optional-features prompt that installs MCP only when chosen.

**Architecture:** API keys live in `@opencloudcms/oauth2` (table, service, guard path for `@ApiKeyAuth()` routes only). The tool layer (`AgentToolRegistry` + zod tools over core services) lives in `@opencloudcms/core` with no new dependency. `@opencloudcms/mcp` depends on core (peer) and `@modelcontextprotocol/sdk`, and is imported by the project's `app.module.ts` only when chosen. The CLI declares optional features once and resolves each by flag → TTY prompt → default.

**Tech Stack:** NestJS 11, Kysely/Postgres 16, zod 3.25, Next.js 16 admin (shadcn components), vitest, commander, `@modelcontextprotocol/sdk` ^1.32 (Streamable HTTP, stateless).

**Spec:** `docs/superpowers/specs/2026-12-06-customers-page-mcp-agent-design.md`

## Global Constraints

- Admin i18n: every new key in all four files `admin/src/i18n/messages/{en-US,vi-VN,fr-FR,id-ID}.ts` (`messages.test.ts` enforces parity).
- API keys: format `occ_<prefix>_<secret>`, prefix 8 chars, secret 32 random bytes base64url, SHA-256 stored, default expiry 90 days, `expiresInDays ∈ {7,30,90,365,null}`, create rate limit 10/hour per user.
- API keys are accepted **only** on routes marked `@ApiKeyAuth()` (only `/api/mcp`). Key management routes accept sessions only.
- Effective key permissions = user's current permissions ∩ key `permissions` (null = all), computed per request.
- Content writes by the agent are drafts; `publish_entry`/`delete_entry` and archiving schema changes need key `allowPublish`/`allowDelete` (both default false).
- Schema/block write tools only when `schemaEditable`.
- MCP: `POST /api/mcp`, stateless; `GET`/`DELETE` → 405; body ≤ 1 MB; 120 tool calls/minute per key; enabled = option → `OPENCLOUDCMS_MCP` (`1|0`) → `schemaEditable`; disabled → no route (404).
- Core and the CLI gain **no** new runtime dependency (prompt uses `node:readline/promises`). Only `@opencloudcms/mcp` depends on the MCP SDK.
- New audit types: `api_key.created`, `api_key.revoked`, `agent.tool_call` (meta never contains full payloads, tokens or secrets).
- Tool errors are `{ code, message, issues? }` with existing codes plus `plan_stale`, `archive_not_allowed`, `not_found`, `forbidden`, `validation_failed`, `rate_limited`.
- Commit messages end with the session attribution lines.
- Integration tests need Postgres (`docker compose up -d`; `TEST_DATABASE_URL` default `postgres://postgres:postgres@localhost:5432/postgres`). Run single files with `pnpm vitest run <path>`.

## Review Focus

1. **Malformed ids in tool input** (non-UUID `documentId`/customer id, unknown `apiId`) → tool error `not_found`, never a 500 or a Postgres cast error. Test in Task 7.
2. **Permissions removed after a key was created** (user moved out of a group) → the next `tools/list` no longer shows the tools and calls answer `forbidden`. Test in Task 8.
3. **Unbounded list output** (`list_entries`/`list_customers` without `limit`) → default 20, max 100, response carries `total`. Test in Task 7.
4. **`init` with stdin not a TTY** (piped, CI) and no flag → never waits for input, uses defaults. Test in Task 9.
5. **Key sent anywhere but `/api/mcp`** (`/api/admin/content`, `/api/auth/api-keys` with `Authorization: Bearer occ_…`) → 401, and an admin cookie on `/api/mcp` without a key → 401. Test in Task 3.

---

### Task 1: Customers admin page

**Files:**
- Create: `packages/core/admin/src/lib/customers.ts`, `packages/core/admin/src/pages/Customers.tsx`
- Modify: `packages/core/admin/src/navigation.ts` (new `customerItems: SettingsItem[]` with `{ to: '/customers', label: 'nav.customers', icon: UsersRoundIcon, permission: 'customers.read' }`), `packages/core/admin/src/components/AppLayout.tsx` (render it after the Page builder group, before Settings), `packages/core/admin/src/router/match.ts` (`SIMPLE.customers → 'customers'`, add `'customers'` to `RouteId`), the admin route renderer that maps `RouteId` → page (same place `settingsUsers` is mapped), `admin/src/lib/can.ts` if it decides landing for users with no other permission, the four message files.
- Test: `packages/core/test/admin/customers.test.ts`, `packages/core/test/admin/router.test.ts` (add case)

**Interfaces:**
- Produces:
  - `type AdminCustomer = { id: string; name: string | null; status: 'active' | 'disabled'; hasPassword: boolean; identifiers: { id: string; kind: 'phone' | 'email'; value: string; verified: boolean }[] }`
  - `listCustomers(p: { q?: string; limit: number; offset: number }): Promise<{ data: AdminCustomer[]; meta: { total: number; limit: number; offset: number } }>`, `getCustomer(id: string): Promise<AdminCustomer>`, `updateCustomer(id: string, patch: { name?: string | null; status?: 'active' | 'disabled' }): Promise<AdminCustomer>` — over `api()` and `/api/admin/customers`.
  - `customerActions(c: AdminCustomer, permissions: readonly string[]): { canEdit: boolean; canDisable: boolean; canEnable: boolean }`
  - `parseCustomersQuery(search: URLSearchParams): { q: string; page: number; id: string | null }` (page ≥ 1, default 1; trims `q`) and `customersHref(s: { q?: string; page?: number; id?: string | null }): string` (omits defaults: `/customers` when empty).
  - `sortIdentifiers(ids: AdminCustomer['identifiers'])`: phone first, then email, stable otherwise.
  - `PAGE_SIZE = 50`.

- [ ] **Step 1: Write the failing tests** in `customers.test.ts`:
  - `customerActions` with `['customers.read']` → all false; with `customers.manage` and active → `{ canEdit: true, canDisable: true, canEnable: false }`; disabled → `{ canEdit: true, canDisable: false, canEnable: true }`.
  - `parseCustomersQuery(new URLSearchParams('q=%20lan%20&page=0'))` → `{ q: 'lan', page: 1, id: null }`; `page=abc` → 1; `page=3&id=x` → `{ q: '', page: 3, id: 'x' }`.
  - `customersHref({})` → `'/customers'`; `customersHref({ q: 'a b', page: 2 })` → `'/customers?q=a+b&page=2'`; `page: 1` omitted.
  - `sortIdentifiers([email, phone])` → `[phone, email]`.
  - `router.test.ts`: `matchRoute(['customers'])` → `{ id: 'customers', params: {}, guarded: true }`.
- [ ] **Step 2:** `pnpm vitest run packages/core/test/admin/customers.test.ts packages/core/test/admin/router.test.ts` → FAIL (module not found / wrong id).
- [ ] **Step 3: Implement** the lib, then `Customers.tsx` per spec Part 1 (PageHeader with total, debounced 300 ms search writing the URL via `customersHref`, Table, pagination from `meta.total`, two empty states, `Sheet` driven by `?id=`, name Save, Disable through `ConfirmDialog` with copy "The customer will be signed out on every device.", toast, in-place row update, 404 → "Customer not found"). Copy the patterns of `pages/Users.tsx`. Add nav item, route, i18n keys.
- [ ] **Step 4:** Tests PASS; `pnpm --filter @opencloudcms/core typecheck && pnpm --filter @opencloudcms/core build` succeed; `messages.test.ts` passes.
- [ ] **Step 5:** Commit `feat(admin): customers page`.

### Task 2: API key storage and service

**Files:**
- Create: `packages/oauth2/src/db/migrations/oauth2_0005_api_keys.ts`, `packages/oauth2/src/api-keys/api-key.service.ts`, `packages/oauth2/src/api-keys/token.ts`
- Modify: `packages/oauth2/src/db/migrations/index.ts`, `packages/oauth2/src/db/types.ts` (`auth_api_keys`), `packages/oauth2/src/audit/audit.service.ts` (`'api_key.created' | 'api_key.revoked' | 'agent.tool_call'`), `packages/oauth2/src/users/user.service.ts` (`setStatus(…,'disabled')` revokes keys via `ApiKeyService.revokeAllForUser`; delete cascades by FK)
- Test: `packages/oauth2/test/unit/api-key-token.test.ts`, `packages/oauth2/test/integration/api-keys-service.test.ts`

**Interfaces:**
- Produces:
  - `token.ts`: `generateApiKey(): { token: string; prefix: string; secretHash: string }`; `parseApiKey(raw: string): { prefix: string; secret: string } | null` (exact `occ_` + 8-char `[a-z0-9]` prefix + `_` + 43-char base64url secret, else null); `hashSecret(secret: string): string`.
  - `type ApiKey = { id; userId; name; prefix; permissions: Permission[] | null; allowPublish: boolean; allowDelete: boolean; expiresAt: Date | null; lastUsedAt: Date | null; createdAt: Date; revokedAt: Date | null }`
  - `ApiKeyService`:
    - `create(userId: string, input: { name: string; permissions?: Permission[] | null; allowPublish?: boolean; allowDelete?: boolean; expiresInDays?: 7 | 30 | 90 | 365 | null }, userPermissions: Permission[], actorMeta?: { ip?; userAgent? }): Promise<ApiKey & { token: string }>` — default `expiresInDays` 90; permissions ⊄ `userPermissions` → `AuthError('validation_failed', 422)`; audit `api_key.created`.
    - `listForUser(userId)`, `listAll(): Promise<(ApiKey & { userEmail: string })[]>`
    - `revoke(id: string, by: { actorId: string; ownerId?: string }): Promise<void>` — `ownerId` set → only that user's key, else `not_found` 404; audit `api_key.revoked`.
    - `revokeAllForUser(userId: string): Promise<number>`
    - `verify(raw: string): Promise<{ key: ApiKey } | null>` — null when unparsable, unknown prefix, hash mismatch (constant-time), revoked or expired; touches `last_used_at` when older than 60 s.

- [ ] **Step 1: Write failing tests.**
  - unit: `parseApiKey(generateApiKey().token)` returns the prefix; `parseApiKey('occ_ABCDEFGH_x')`, `'Bearer occ_…'`, `''` → null; two `generateApiKey()` differ.
  - integration (fresh DB via `startTestDb`): migration up creates `auth_api_keys`, down drops it; `create` returns `token` once, row stores no token text (`secret_hash !== token`); default `expiresAt ≈ now + 90 d`; `permissions: ['content.read','settings.users']` with user perms `['content.read']` → 422; `verify(token)` → key; after `revoke` → null; with `expires_at` in the past → null; wrong secret same prefix → null; `setStatus(user,'disabled')` → `verify` null; `revoke(id, { actorId, ownerId: other })` → 404; audit rows `api_key.created`/`api_key.revoked` exist.
- [ ] **Step 2:** `pnpm vitest run packages/oauth2/test/unit/api-key-token.test.ts packages/oauth2/test/integration/api-keys-service.test.ts` → FAIL.
- [ ] **Step 3: Implement** migration (columns per spec Part 2, `prefix` unique, index on `user_id`, FK cascade) and the service; register `ApiKeyService` in `OAuth2Module` and export it from `src/index.ts`.
- [ ] **Step 4:** PASS; `pnpm vitest run packages/oauth2/test/integration/migration.test.ts` still passes (update its table list if it asserts the full set).
- [ ] **Step 5:** Commit `feat(oauth2): personal API keys storage`.

### Task 3: API key authentication and management routes

**Files:**
- Create: `packages/oauth2/src/guard/api-key-auth.decorator.ts`, `packages/oauth2/src/guard/api-key-authenticator.ts`, `packages/oauth2/src/api-keys/api-keys.controller.ts`
- Modify: `packages/oauth2/src/guard/auth.guard.ts` (`modeOf` gains `'apiKey'`), `packages/oauth2/src/oauth2.module.ts`, `packages/oauth2/src/index.ts`, `packages/oauth2/README.md` ("API keys" section)
- Test: `packages/oauth2/test/integration/api-keys-api.test.ts`

**Interfaces:**
- Consumes: `ApiKeyService` (Task 2), `UserService`, permissions computation used by `SessionAuthenticator`.
- Produces:
  - `ApiKeyAuth(): MethodDecorator & ClassDecorator`, metadata key `API_KEY_AUTH_KEY`.
  - `RequestApiKey = { id: string; allowPublish: boolean; allowDelete: boolean }`; `request.apiKey`; `CurrentApiKey()` param decorator.
  - `ApiKeyAuthenticator.authenticate(req): Promise<RequestUser>` — reads only `Authorization: Bearer <token>`; user must be active; `permissions` = user ∩ key; on any failure `AuthError('unauthenticated', 401, 'Authentication required')` (same body); does not touch cookies.
  - Guard, `apiKey` mode: Origin absent → OK; present and ≠ `publicUrl` origin → `403 origin_mismatch`; then `ApiKeyAuthenticator`; then `@RequirePermission` checks as today. Every other mode ignores `Authorization: Bearer occ_…` (unchanged behaviour → 401 without a session).
  - Routes (session only): `GET /api/auth/api-keys`, `POST /api/auth/api-keys` (201, body per spec; rate limit 10/hour/user → 429 `rate_limited` with `Retry-After`), `DELETE /api/auth/api-keys/:id` (204); `GET /api/admin/api-keys` and `DELETE /api/admin/api-keys/:id` with `@RequirePermission('settings.users')`; `DELETE /api/admin/users/:id/api-keys` (revoke all, `settings.users`) → `{ revoked: number }`. All `Cache-Control: no-store`. Non-UUID ids → 404.

- [ ] **Step 1: Write failing tests** (createTestApp with a test-only controller `@ApiKeyAuth() @Controller('api/mcp-probe')` returning `{ user, apiKey }`, plus one `@RequirePermission('content.update')` handler):
  - created key → probe 200 with narrowed permissions and `apiKey.allowPublish === false`.
  - same token on `GET /api/admin/customers` and on `GET /api/auth/api-keys` → 401 (Review Focus 5).
  - admin cookie, no Authorization, on probe → 401.
  - key with `permissions: ['content.read']` on the `content.update` handler → 403 `forbidden`.
  - probe with `Origin: https://evil.test` → 403 `origin_mismatch`; without Origin → 200.
  - revoked key → 401; disabled user → 401.
  - `POST /api/auth/api-keys` returns `token` once; `GET` list never contains `token` or `secretHash`; 11th create within the hour → 429.
  - contenter (no `settings.users`) on `GET /api/admin/api-keys` → 403; admin → sees both users' keys; `DELETE /api/admin/users/:id/api-keys` → `{ revoked: n }` and those tokens → 401.
  - `DELETE /api/auth/api-keys/not-a-uuid` → 404.
- [ ] **Step 2:** `pnpm vitest run packages/oauth2/test/integration/api-keys-api.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Reuse the user-permission computation the session path uses (extract a shared function if it is private).
- [ ] **Step 4:** PASS; `pnpm vitest run packages/oauth2/test/integration/guard.test.ts packages/oauth2/test/integration/customer-guard.test.ts` still pass.
- [ ] **Step 5:** Commit `feat(oauth2): API key authentication and management routes`.

### Task 4: API keys in the admin (Account and Users)

**Files:**
- Create: `packages/core/admin/src/lib/api-keys.ts`, `packages/core/admin/src/components/ApiKeysSection.tsx`
- Modify: `packages/core/admin/src/pages/Account.tsx`, `packages/core/admin/src/pages/Users.tsx` (keys count column + "Revoke API keys" action through `ConfirmDialog`, shown with `settings.users`), message files
- Test: `packages/core/test/admin/api-keys.test.ts`

**Interfaces:**
- Consumes: routes from Task 3.
- Produces:
  - `listApiKeys()`, `createApiKey(input)`, `revokeApiKey(id)`, `listAllApiKeys()`, `revokeUserApiKeys(userId)`.
  - `grantablePermissions(own: readonly Permission[]): Permission[]` — `own` in `PERMISSIONS` order.
  - `mcpConfigSnippet(publicUrl: string, token: string): string` — pretty JSON `{ "mcpServers": { "opencloudcms": { "type": "http", "url": "<publicUrl>/api/mcp", "headers": { "Authorization": "Bearer <token>" } } } }`; trailing `/` on `publicUrl` removed.
  - `keyStatus(k, now: Date): 'active' | 'expired' | 'revoked'`.

- [ ] **Step 1: Failing tests:** `mcpConfigSnippet('http://localhost:4000/', 'occ_x')` parses to the object above with url `http://localhost:4000/api/mcp`; `grantablePermissions(['customers.read','content.read'])` → `['content.read','customers.read']`; `keyStatus` for revoked (wins over expired), expired, active (null `expiresAt`).
- [ ] **Step 2:** `pnpm vitest run packages/core/test/admin/api-keys.test.ts` → FAIL.
- [ ] **Step 3: Implement** the lib and `ApiKeysSection` per spec Part 2 "Admin UI": table (name, `occ_<prefix>…`, permissions summary "All" or count, expires, last used, status badge, Revoke), "New key" dialog (name 1–100, checkboxes from `grantablePermissions`, two switches "Allow publishing" / "Allow deleting and archiving" off by default, expiry select 7/30/90/365/Never default 90). After create: one-time dialog with token + Copy + `mcpConfigSnippet` + note "This key is shown once." Users page: count + revoke-all.
- [ ] **Step 4:** PASS; core typecheck and build succeed; messages parity passes.
- [ ] **Step 5:** Commit `feat(admin): API keys on Account and Users`.

### Task 5: Core service seams for the agent

**Files:**
- Create: `packages/core/src/taxonomy.service.ts`
- Modify: `packages/core/src/system.controller.ts` (delegate to `TaxonomyService`, same responses), `packages/core/src/schema-builder.ts` (`preview` result gains `archives` and `planHash`; new `planHashOf`), `packages/core/src/opencloudcms.module.ts` (provide/export `TaxonomyService`, export `OPENCLOUDCMS_OPTIONS`, `SchemaBuilderService`, `BlocksService`)
- Test: `packages/core/test/unit/plan-hash.test.ts`, existing `packages/core/test/integration/*` for taxonomies and builder

**Interfaces:**
- Produces:
  - `TaxonomyService`: `list()`, `create({ slug, name })` (kebab-case slug, else `BadRequestException`), `terms(slug)`, `createTerm(slug, body)` — bodies moved verbatim from the controller.
  - `SchemaBuilderService.preview(change)` → `{ changed, summary, warnings, sql, archives: boolean, planHash: string }`; `archives` = `r.diff.operations.some(o => o.kind === 'dropType' || o.kind === 'dropField')`.
  - `planHashOf(change: { upsert?: ContentTypeDefinition; removeId?: string }, summary: string[]): string` — sha256 hex of a stable JSON of `{ change, summary }` (keys sorted; never includes the migration stamp).

- [ ] **Step 1: Failing tests:** `planHashOf` equal for the same change with keys in different order; differs when `summary` differs; integration: preview of a definition dropping a field → `archives: true`; adding a field → `false`; two previews of the same change a second apart → same `planHash`; taxonomy REST tests unchanged and green.
- [ ] **Step 2:** `pnpm vitest run packages/core/test/unit/plan-hash.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** PASS; `pnpm vitest run packages/core/test/integration` green.
- [ ] **Step 5:** Commit `refactor(core): taxonomy service, archive flag and plan hash on schema preview`.

### Task 6: Agent tool layer, schema/block/taxonomy/overview tools

**Files:**
- Create: `packages/core/src/agent/types.ts`, `packages/core/src/agent/registry.ts`, `packages/core/src/agent/errors.ts`, `packages/core/src/agent/guide.md`, `packages/core/src/agent/tools/overview.tools.ts`, `packages/core/src/agent/tools/schema.tools.ts`, `packages/core/src/agent/tools/blocks.tools.ts`, `packages/core/src/agent/tools/taxonomy.tools.ts`, `packages/core/src/agent/index.ts`
- Modify: `packages/core/src/opencloudcms.module.ts` (provide/export `AgentToolRegistry`), `packages/core/src/index.ts` (export `AgentToolRegistry`, `AgentContext`, `AgentTool`, `AgentToolError`, `ApiKeyAuth`, `CurrentApiKey` re-exported from oauth2), `packages/core/package.json` (`files` includes the guide: copy `guide.md` into `dist/agent/` in the build script)
- Test: `packages/core/test/unit/agent-registry.test.ts`, `packages/core/test/integration/agent-schema-tools.test.ts`

**Interfaces:**
- Consumes: `SchemaBuilderService.preview/apply`, `planHashOf` (Task 5), `ContentRegistry`, `BlocksService`, `TaxonomyService`, `AuditService` (oauth2), `RequestApiKey` (Task 3).
- Produces:
  - `AgentTool<I>` and `AgentContext` exactly as spec Part 3; `apiKey?: RequestApiKey`.
  - `class AgentToolError extends Error { constructor(public code: string, message: string, public issues?: unknown[]) }`.
  - `AgentToolRegistry`: `register(...tools: AgentTool<any>[])`, `available(ctx): AgentTool<any>[]` (permissions ⊆ `ctx.user.permissions`; `requires.schemaEditable` ⇒ option on; `requires.allowPublish/allowDelete` ⇒ `ctx.apiKey?.allow…` true), `call(name, input, ctx): Promise<unknown>` — unknown or unavailable tool → `AgentToolError('forbidden')`; zod failure → `validation_failed` with `issues` (`path`, `message`); `HttpException`/`AuthError` mapped to `{ code, message, issues }` (404 → `not_found`); writes audited as `agent.tool_call` meta `{ tool, apiKeyId, targets }` where `targets` = ids found in input/result (`apiId`, `documentId`, `id`).
  - `readGuide(): string` — bundled `guide.md`.
  - Tools: `get_overview`, `get_guide`, `list_content_types`, `get_content_type`, `new_ids`, `plan_content_type_change`, `apply_content_type_change`, `list_blocks`, `get_block`, `save_block`, `delete_block`, `list_taxonomies`, `list_terms`, `create_term` — permissions/requires per spec table. `apply_content_type_change`: re-runs `preview`; `planHash` mismatch → `plan_stale`; `archives && !ctx.apiKey?.allowDelete` → `archive_not_allowed`; then `apply`.
  - `guide.md` content: spec Part 5 bullet "AGENTS.md" (schema-as-code, never hand-edit `migrations/` or `src/generated/`, plan → apply flow, drafts only, where hooks/extensions/blocks live, `pnpm opencloudcms generate`, test commands).

- [ ] **Step 1: Failing tests.**
  - unit (registry with fake tools): tool needing `content.update` hidden for a user without it; `requires.allowPublish` hidden when `apiKey.allowPublish` false; `requires.schemaEditable` hidden when off; `call` on a hidden tool → `forbidden`; bad input → `validation_failed` with issue path; write tool records one audit row with `apiKeyId` and no input payload.
  - integration (`createCoreTestApp` with `schemaEditable: true`, a `product` type): `plan_content_type_change` adding a field returns `planHash`, `archives: false`; `apply_content_type_change` with that hash creates the migration and the registry shows the field; apply with a hash from an older definition → `plan_stale`; plan removing a field → `archives: true`, apply without `allowDelete` → `archive_not_allowed`, with it → applied; with `schemaEditable: false` the schema write tools are not in `available`; `get_overview` lists `product` and `schemaEditable`.
- [ ] **Step 2:** `pnpm vitest run packages/core/test/unit/agent-registry.test.ts packages/core/test/integration/agent-schema-tools.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Tools call services, not HTTP. Descriptions are written for a model: one sentence of purpose, then the input rules (e.g. "Call plan_content_type_change first and pass its planHash").
- [ ] **Step 4:** PASS; core typecheck and build; `dist/agent/guide.md` exists after build.
- [ ] **Step 5:** Commit `feat(core): agent tool layer with schema, block and taxonomy tools`.

### Task 7: Entry, page and customer tools

**Files:**
- Create: `packages/core/src/agent/tools/entries.tools.ts`, `packages/core/src/agent/tools/pages.tools.ts`, `packages/core/src/agent/tools/customers.tools.ts`
- Modify: `packages/core/src/agent/index.ts` (register), services if a controller-only check must move (workflow/page access checks used by `AdminContentController`)
- Test: `packages/core/test/integration/agent-content-tools.test.ts`

**Interfaces:**
- Consumes: Task 6 registry; `EntriesService` (`list/get/create/update/publish/remove/transition/versions`), `PagesService` (`byPath`, `bases`, `blocksCheck`), `CustomerService`, `CustomerSessionsRevoker`, `parseListQuery` semantics.
- Produces tools per spec table: `list_entries` (`{ apiId, status?: 'draft'|'published', locale?, filter?: Record<string,string>, sort?, limit?: 1–100 default 20, offset? }` → `{ data, total }` with each item reduced to `documentId`, display title field, `status`, `updatedAt`), `get_entry`, `get_entry_versions`, `create_entry`, `update_entry`, `submit_entry`, `publish_entry`, `delete_entry`, `get_page_by_path`, `list_base_pages`, `check_page_blocks`, `list_customers` (`q?`, `limit` 1–100 default 20, `offset`), `get_customer`, `update_customer` (`{ id, name?, status? }`; disable → `revoker.revokeAll`; audit `customer.update` with `actorId`). Entry writes pass `actor: { kind: 'admin', id: ctx.user.id }`.

- [ ] **Step 1: Failing tests:**
  - `create_entry` on `product` → draft exists, `published` lookup empty, hook saw `actor.kind === 'admin'`.
  - `update_entry` then `get_entry` shows the change.
  - `list_entries` without `limit` on 30 rows → 20 items, `total: 30`; `limit: 500` → `validation_failed` (Review Focus 3).
  - `get_entry` with `documentId: 'nope'` and `list_entries` with `apiId: 'ghost'` → `not_found` (Review Focus 1); `get_customer` `{ id: '123' }` → `not_found`.
  - `publish_entry` absent from `available` without `allowPublish`; with it and `content.publish` → published row exists.
  - `submit_entry` follows the workflow (status pending review).
  - `get_page_by_path('/')` returns the seeded home page draft.
  - `update_customer` `{ status: 'disabled' }` → customer sessions revoked, audit row `customer.update`.
- [ ] **Step 2:** `pnpm vitest run packages/core/test/integration/agent-content-tools.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(core): agent tools for entries, pages and customers`.

### Task 8: `@opencloudcms/mcp` package

**Files:**
- Create: `packages/mcp/{package.json,tsconfig.json,README.md}`, `packages/mcp/src/index.ts`, `packages/mcp/src/mcp.module.ts`, `packages/mcp/src/mcp.controller.ts`, `packages/mcp/src/server.ts`
- Modify: `pnpm-workspace.yaml` if packages are listed explicitly, release scripts' package list if any (`scripts/release-version.mjs`)
- Test: `packages/mcp/test/mcp.e2e.test.ts`

**Interfaces:**
- Consumes: `AgentToolRegistry`, `AgentContext`, `AgentToolError`, `ApiKeyAuth`, `CurrentApiKey`, `CurrentUser`, `OPENCLOUDCMS_OPTIONS`, `readGuide` (core).
- Produces:
  - `McpModule.forRoot(opts?: { enabled?: boolean }): DynamicModule` — resolves enabled (option → `OPENCLOUDCMS_MCP` `'1'|'0'` → `schemaEditable`); disabled → module with no controllers; enabled → logs `MCP server at <publicUrl>/api/mcp (API key required)`.
  - `McpController`: `@ApiKeyAuth() @Post('api/mcp')` builds `createMcpServer(registry, ctx)` and a stateless `StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` per request; `@Get`/`@Delete` → 405 JSON-RPC error. Per-key rate limit 120/min → JSON-RPC error with code `rate_limited`. Body > 1 MB → 413.
  - `createMcpServer(registry, ctx): McpServer` — server info `{ name: 'opencloudcms', version }`; one `registerTool` per `registry.available(ctx)` with the tool's zod shape; handler returns `{ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }`, `AgentToolError` → `{ isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message, issues }) }] }`; resource `opencloudcms://guide` (`text/markdown`); prompt `build_site`.
  - package.json: deps `@modelcontextprotocol/sdk: ^1.32.0`; peers `@opencloudcms/core`, `@nestjs/common`, `@nestjs/core`, `reflect-metadata`, `rxjs`, `zod`; dev deps workspace core.

- [ ] **Step 1: Failing E2E test** (core test app + `McpModule.forRoot({ enabled: true })`, admin user + key; SDK `Client` + `StreamableHTTPClientTransport` with the bearer header):
  - initialize → `tools/list` includes `get_overview`, excludes `publish_entry`.
  - plan → apply a new `article` type → `create_entry` → `list_entries` returns it.
  - narrow the user's groups after the key exists → next `tools/list` lacks `create_entry`, calling it returns `isError` with `forbidden` (Review Focus 2).
  - no Authorization → HTTP 401; `GET /api/mcp` with key → 405.
  - `forRoot({ enabled: false })` → `POST /api/mcp` 404; env `OPENCLOUDCMS_MCP=0` with `schemaEditable` → 404.
  - 121 calls in a minute (lower limit injected through an exported `MCP_RATE_LIMIT` token) → `rate_limited`.
- [ ] **Step 2:** `pnpm install && pnpm vitest run packages/mcp/test/mcp.e2e.test.ts` → FAIL.
- [ ] **Step 3: Implement**; README with setup for existing projects (`pnpm add @opencloudcms/mcp`, add `McpModule.forRoot()` to `app.module.ts`, create a key on Account, paste the snippet) and the security notes (drafts by default, keys scoped, production needs `OPENCLOUDCMS_MCP=1`).
- [ ] **Step 4:** PASS; `pnpm --filter @opencloudcms/mcp build && pnpm --filter @opencloudcms/mcp typecheck`; `pnpm --filter @opencloudcms/core build` shows core does not import the package (`grep -r "@opencloudcms/mcp" packages/core/src` empty).
- [ ] **Step 5:** Commit `feat(mcp): MCP server package over the agent tools`.

### Task 9: `init` optional features, MCP feature, AGENTS.md, example and docs

**Files:**
- Create: `packages/cli/src/init/features.ts`, `packages/cli/src/init/prompt.ts`
- Modify: `packages/cli/src/init/index.ts` (`InitOptions.features?: Record<string, boolean>`; apply chosen features; always write `AGENTS.md` from `t.agentsMd()`), `packages/cli/src/init/templates.ts` (`agentsMd()`, `appModuleTs({ mcp: boolean })`, `mcpJsonExample(port)`, next-steps MCP block), `packages/cli/src/index.ts` (`--mcp` / `--no-mcp`, `--yes`; resolve features before `runInit`), `examples/my-store/{package.json,src/app.module.ts}` (+ `AGENTS.md`, `.mcp.json.example`), `CHANGELOG.md`, `README.md` (short "AI agent (MCP)" section)
- Test: `packages/cli/test/features.test.ts`, `packages/cli/test/init.test.ts` (add cases)

**Interfaces:**
- Consumes: `readGuide` text — `agentsMd()` must return the same text as `packages/core/src/agent/guide.md` (CLI copies it at build time from core's source; a test asserts equality).
- Produces:
  - `InitFeature` exactly as spec Part 5; `FeatureContext = { deps: Record<string,string>; files: Map<string,string>; nextSteps: string[]; link?: string; version: string; port: number }`.
  - `INIT_FEATURES: InitFeature[]` = `[mcpFeature]` (`key 'mcp'`, question "Enable the AI agent server (MCP) for Claude Code / Cursor?", default false, flag `--mcp`).
  - `resolveFeatures(flags: Record<string, boolean | undefined>, io: { interactive: boolean; ask(question: string, def: boolean): Promise<boolean> }): Promise<Record<string, boolean>>` — flag → (interactive ? ask : default); asks in `INIT_FEATURES` order before any file is written.
  - `createAsk(): { ask; close }` with `node:readline/promises`; answers `y|yes` / `n|no` case-insensitive, empty → default, anything else → asks again; Ctrl+C rejects → command exits 130 with no files written.
  - `interactive = process.stdin.isTTY && process.stdout.isTTY && !opts.yes`.
  - mcp feature: dep `@opencloudcms/mcp` (`^<version>` or `link:<repo>/packages/mcp`), `appModuleTs({ mcp: true })` adds `import { McpModule } from '@opencloudcms/mcp'` and `McpModule.forRoot()` after `OpenCloudCmsModule.forRoot`, `.mcp.json.example` with `http://localhost:<port>/api/mcp` and `Bearer ${OPENCLOUDCMS_API_KEY}`, next-steps lines.

- [ ] **Step 1: Failing tests.**
  - `resolveFeatures({ mcp: true }, { interactive: true, ask: spy })` → `{ mcp: true }`, spy not called.
  - `resolveFeatures({}, { interactive: false, ask: spy })` → `{ mcp: false }`, spy not called (Review Focus 4).
  - interactive with ask → true → `{ mcp: true }`.
  - prompt parser: `'' → default`, `'Y'`, `'yes'`, `'No'`; `'maybe'` asks again (fake readline).
  - `runInit(dir, { ...base, features: { mcp: false } })` → `package.json` has no `@opencloudcms/mcp`, `app.module.ts` has no `McpModule`, no `.mcp.json.example`, `AGENTS.md` present.
  - `features: { mcp: true }` → all present; generated `src/app.module.ts` parses with `typescript` without syntax errors (as existing init tests do); with `link` the dep is `link:…/packages/mcp`.
  - `agentsMd()` equals core's `guide.md`.
- [ ] **Step 2:** `pnpm vitest run packages/cli/test/features.test.ts packages/cli/test/init.test.ts` → FAIL.
- [ ] **Step 3: Implement**; wire my-store with MCP; CHANGELOG entry covering customers page, API keys, agent tools, `@opencloudcms/mcp`, `init --mcp`.
- [ ] **Step 4:** PASS; full suite `pnpm test` and `pnpm typecheck` green.
- [ ] **Step 5:** Commit `feat(cli): init asks for optional features; MCP feature and AGENTS.md`.
