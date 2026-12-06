# AGENTS.md — working on an OpenCloudCMS project

This project runs on OpenCloudCMS: a NestJS backend with a Next.js storefront and admin. Read this before changing
content types, blocks or entries, whether you edit files or use the MCP tools (`get_overview` first).

## Schema as code

- Content types live in `src/content-types/<name>/<name>.schema.ts` (`defineContentType`). They are the source of
  truth; the database follows them through migrations.
- Never write DDL, and never edit `migrations/` or `src/generated/` by hand. Both are produced by the tooling and are
  committed as they are generated.
- After changing a `*.schema.ts` file yourself, run `<pm> run opencloudcms migrate:create` and then
  `<pm> run opencloudcms migrate:up`. To refresh `src/generated/` only, run `<pm> run opencloudcms generate`.
  (`<pm>` is the project's package manager: `pnpm`, `npm` or `yarn`; npm needs `--` before the arguments, as in
  `npm run opencloudcms -- migrate:up`.)
- Ids (`ct_…` for types, `fld_…` for fields) are stable: keep the id of an existing type or field, and take fresh ids
  for new ones (`new_ids`). Renaming a field keeps its id; a new id means a new column.

## Changing content types with the tools

Schema tools exist only while schema editing is on (development, `schemaEditable`).

1. `get_content_type` (or `list_content_types`) to read the current definition.
2. `plan_content_type_change` with the whole new `definition` (or a `removeId`). It changes nothing and returns the
   summary, warnings, SQL, `archives` and a `planHash`. Read the summary and warnings.
3. `apply_content_type_change` with the same input and that `planHash`. It writes the schema file and the migration,
   runs it and reloads the types. A different input or a project that changed in between gives `plan_stale`: plan
   again.
- Dropping a field or a type archives its data (tables and columns are renamed, not deleted). That needs an API key
  that allows deletes; otherwise apply answers `archive_not_allowed`.

## Content

- Entries you create or update are drafts. Publishing and deleting are separate tools that appear only when the API
  key allows them; otherwise leave publishing to a person in the admin.
- Pages are entries of the `opencloudcmsPage` type; their content is a list of blocks.

## Where code lives

- Entry hooks and other server extensions: `src/extensions/` (exported from `src/extensions/index.ts`).
- Page blocks: `src/blocks/`. Composed blocks (`<kebab>/<kebab>.block.ts`, edited with `save_block` or the Block
  Builder) are listed in `src/blocks/composed.ts`, which is generated; blocks written in TSX are registered in
  `src/blocks/index.ts`.
- Page actions: `src/actions/` (optional; create the folder when the project needs one). Content groups:
  `src/content-groups.ts`. Project config: `opencloudcms.config.ts`.
- Nest wiring: `src/app.module.ts`.

## Checks

- `<pm> run typecheck` for the server code, `<pm> run typecheck:next` for the Next app.
- Run the project's tests (`<pm> test` when a `test` script is present) after changing hooks, blocks or actions.
