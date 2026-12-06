# @opencloudcms/mcp

MCP server for OpenCloudCMS: lets an AI agent (Claude Code, Cursor, any MCP client) build content types and
entries through the project's agent tools, over Streamable HTTP at `POST /api/mcp`.

Part of [OpenCloudCMS](https://github.com/anhdev97/Open-CMS): see the [main README](https://github.com/anhdev97/Open-CMS#readme) for setup and documentation.

## Setup in an existing project

New projects get this from `opencloudcms init --mcp`. For a project created without it:

1. Add the package:

   ```sh
   pnpm add @opencloudcms/mcp
   ```

2. Import the module next to `OpenCloudCmsModule.forRoot()` in `src/app.module.ts`:

   ```ts
   import { McpModule } from '@opencloudcms/mcp';

   @Module({
     imports: [
       OpenCloudCmsModule.forRoot({ /* ... */ }),
       McpModule.forRoot(),
     ],
   })
   export class AppModule {}
   ```

   On startup the log shows `MCP server at <publicUrl>/api/mcp (API key required)`.

3. In the admin, open **Account → API keys** and create a key. The dialog shows the key once, an
   `export OPENCLOUDCMS_API_KEY=<key>` line to run in the shell that starts your MCP client, and a config snippet
   that reads the key from that variable. Put the snippet in your MCP client's config (for Claude Code, `.mcp.json`
   in the project; `init --mcp` writes it as `.mcp.json.example`, so copy that file to `.mcp.json`):

   ```json
   {
     "mcpServers": {
       "opencloudcms": {
         "type": "http",
         "url": "http://localhost:4000/api/mcp",
         "headers": { "Authorization": "Bearer ${OPENCLOUDCMS_API_KEY}" }
       }
     }
   }
   ```

   The key stays in the environment variable, never in the file. `.mcp.json` is in the generated `.gitignore`; do
   not commit it (commit `.mcp.json.example` instead).

## What the server offers

- **Tools**: core's agent tools (`get_overview`, content types via `plan_content_type_change` /
  `apply_content_type_change`, blocks, taxonomies, entries, pages, customers). `tools/list` shows only the tools the
  key may call. Results are JSON text plus `structuredContent`; failures are `isError` results whose text is
  `{ "code", "message", "issues"? }` (`forbidden`, `validation_failed`, `not_found`, `plan_stale`, `rate_limited`, …).
- **Resource** `opencloudcms://guide`: the agent guide (same text as `AGENTS.md`), `text/markdown`.
- **Prompt** `build_site`: a short start instruction (begin with `get_overview`).

Stateless mode: every `POST` is answered on its own (no session id); `GET` and `DELETE` answer `405`.

## Enabling

`McpModule.forRoot({ enabled? })` resolves, in order:

1. the `enabled` option;
2. the env variable `OPENCLOUDCMS_MCP` (`1`, `true`, `yes`, `on` = on; `0`, `false`, `no`, `off` = off; case-insensitive;
   any other value logs a warning and is ignored);
3. core's `schemaEditable` (on in development, off in production by default).

When disabled, `/api/mcp` answers `404` and nothing is logged.

## Security

- **API key only.** `/api/mcp` accepts `Authorization: Bearer occ_…` and nothing else; an admin session does not work
  there, and a key works nowhere else. A browser `Origin` other than the public URL's is refused (`403`).
- **Keys are scoped.** A key acts as its user with the permissions chosen when it was created, further narrowed to the
  user's current permissions on every request: removing a user from a group removes tools at once. Revoking the key,
  its expiry, or disabling the user stops it (`401`).
- **Drafts by default.** `create_entry` / `update_entry` write drafts. `publish_entry` needs a key created with
  *allow publish*, `delete_entry` and archiving schema changes need *allow delete*. Every write is audited as
  `agent.tool_call` (tool, key id and target ids; never the payload).
- **Production is opt-in.** With the default `schemaEditable: false` in production, the server is off; set
  `OPENCLOUDCMS_MCP=1` to expose it (schema tools stay unavailable while the schema is not editable).
- **Limits.** Request body 1 MB (`413`); 120 tool calls per minute per key (`rate_limited`). To change the limit,
  provide the `MCP_RATE_LIMIT` token (`{ limit, windowSec }`) from a global module.
