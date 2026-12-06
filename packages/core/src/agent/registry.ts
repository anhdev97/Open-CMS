import * as fs from 'node:fs';
import * as path from 'node:path';
import { Logger } from '@nestjs/common';
import type { z } from 'zod';
import { AuditService } from '@opencloudcms/oauth2';
import type { ResolvedOpenCloudCmsOptions } from '../options';
import { AgentToolError, isUnexpectedToolError, toAgentToolError } from './errors';
import type { AgentContext, AgentTool } from './types';

const TARGET_KEYS = ['apiId', 'documentId', 'id'] as const;

/** `apiId` / `documentId` / `id` values at the top level of `v` and of its direct child objects (not arrays). */
function targetsOf(...values: unknown[]): string[] {
  const out = new Set<string>();
  const take = (o: unknown) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const k of TARGET_KEYS) {
      const x = (o as Record<string, unknown>)[k];
      if (typeof x === 'string' || typeof x === 'number') out.add(String(x));
    }
  };
  for (const v of values) {
    take(v);
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const child of Object.values(v)) take(child);
  }
  return [...out];
}

let guideCache: string | undefined;

/** The bundled agent guide (`agent/guide.md`, the canonical AGENTS.md). Works from `dist/` and from `src/`. */
export function readGuide(): string {
  guideCache ??= fs.readFileSync(path.join(__dirname, 'guide.md'), 'utf8');
  return guideCache;
}

/**
 * The agent tools of this app. Transports (MCP) list `available(ctx)` and run `call(...)`; both re-check
 * permissions and `requires`, so a tool the caller may not see cannot be called either.
 */
export class AgentToolRegistry {
  private readonly tools = new Map<string, AgentTool<any>>();
  private readonly logger = new Logger('AgentTools');

  constructor(
    private readonly options: Pick<ResolvedOpenCloudCmsOptions, 'schemaEditable'>,
    private readonly audit: AuditService,
  ) {}

  register(...tools: AgentTool<any>[]): void {
    for (const t of tools) {
      if (this.tools.has(t.name)) throw new Error(`Agent tool "${t.name}" is already registered`);
      this.tools.set(t.name, t);
    }
  }

  private allowed(t: AgentTool<any>, ctx: AgentContext): boolean {
    const have = new Set(ctx.user.permissions);
    if (!t.permissions.every((p) => have.has(p))) return false;
    if (t.requires?.schemaEditable && !this.options.schemaEditable) return false;
    if (t.requires?.allowPublish && !ctx.apiKey?.allowPublish) return false;
    if (t.requires?.allowDelete && !ctx.apiKey?.allowDelete) return false;
    return true;
  }

  available(ctx: AgentContext): AgentTool<any>[] {
    return [...this.tools.values()].filter((t) => this.allowed(t, ctx));
  }

  async call(name: string, input: unknown, ctx: AgentContext): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool || !this.allowed(tool, ctx)) throw new AgentToolError('forbidden', `Tool "${name}" is not available to this API key`);
    const parsed = (tool.input as z.ZodTypeAny).safeParse(input ?? {});
    if (!parsed.success) {
      throw new AgentToolError(
        'validation_failed',
        `Invalid input for ${name}`,
        parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
      );
    }
    let result: unknown;
    try {
      result = await tool.run(parsed.data, ctx);
    } catch (e) {
      if (isUnexpectedToolError(e)) this.logger.error(`Tool ${name} failed (request ${ctx.requestId})`, e instanceof Error ? e.stack : String(e));
      throw toAgentToolError(e);
    }
    if (tool.write) {
      try {
        await this.audit.record({
          type: 'agent.tool_call',
          actorId: ctx.user.id,
          meta: { tool: name, apiKeyId: ctx.apiKey?.id ?? null, targets: targetsOf(parsed.data, result) },
        });
      } catch (e) {
        // The write is committed: report it as done rather than as a failure the model would retry.
        this.logger.error(`Audit of tool ${name} failed (request ${ctx.requestId})`, e instanceof Error ? e.stack : String(e));
      }
    }
    return result;
  }
}
