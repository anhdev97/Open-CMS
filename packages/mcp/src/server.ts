import * as fs from 'node:fs';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { AgentToolError, readGuide, type AgentContext, type AgentToolRegistry } from '@opencloudcms/core';

export const GUIDE_URI = 'opencloudcms://guide';

let versionCache: string | undefined;

/** This package's version (read from package.json; works from `dist/` and `src/`). */
export function packageVersion(): string {
  versionCache ??= (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
  return versionCache;
}

export interface McpServerHooks {
  /** Called before every tool call; return an AgentToolError (e.g. `rate_limited`) to refuse it. */
  beforeCall?: (name: string) => AgentToolError | undefined;
}

const toolError = (e: AgentToolError): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ code: e.code, message: e.message, ...(e.issues ? { issues: e.issues } : {}) }) }],
});

/**
 * An MCP server for one request: the tools are those `registry.available(ctx)` lists (so `tools/list` shows only what
 * this key may call), plus the guide resource and the `build_site` prompt.
 *
 * `tools/call` goes straight to `registry.call`, which validates the input with the tool's zod schema and re-checks
 * permissions: a tool this key may not call answers `forbidden` (not the SDK's "tool not found"), and invalid input
 * answers `validation_failed` with its issues.
 */
export function createMcpServer(registry: AgentToolRegistry, ctx: AgentContext, hooks: McpServerHooks = {}): McpServer {
  const server = new McpServer({ name: 'opencloudcms', version: packageVersion() });

  const call = async (name: string, args: unknown): Promise<CallToolResult> => {
    const refused = hooks.beforeCall?.(name);
    if (refused) return toolError(refused);
    try {
      const result = await registry.call(name, args, ctx);
      const text: CallToolResult = { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
      // MCP's structuredContent must be a JSON object; every core tool returns one.
      const isObject = !!result && typeof result === 'object' && !Array.isArray(result);
      return isObject ? { ...text, structuredContent: result as Record<string, unknown> } : text;
    } catch (e) {
      // registry.call already turns unexpected errors into internal_error (and logs them).
      if (e instanceof AgentToolError) return toolError(e);
      throw e;
    }
  };

  const tools = registry.available(ctx);
  for (const tool of tools) {
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.input }, (args: unknown) => call(tool.name, args));
  }
  if (tools.length) {
    // Replace the SDK's tools/call handler (it answers unknown tools itself and pre-parses arguments).
    server.server.removeRequestHandler('tools/call');
    server.server.setRequestHandler(CallToolRequestSchema, (req) => call(req.params.name, req.params.arguments ?? {}));
  }

  server.registerResource(
    'guide',
    GUIDE_URI,
    { title: 'OpenCloudCMS agent guide', description: 'How to work on an OpenCloudCMS project (same text as AGENTS.md)', mimeType: 'text/markdown' },
    (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: readGuide() }] }),
  );

  server.registerPrompt(
    'build_site',
    { title: 'Build a site', description: 'Start building content types and pages for this OpenCloudCMS project' },
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'You are building an OpenCloudCMS site through its MCP tools. Call get_overview first to see the project, ' +
              `the content types and the tools you may use; read the guide (resource ${GUIDE_URI} or get_guide) before changing the schema. ` +
              'Change content types with plan_content_type_change then apply_content_type_change; entries are created as drafts.',
          },
        },
      ],
    }),
  );
  return server;
}
