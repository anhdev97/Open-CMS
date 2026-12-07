import { z } from 'zod';
import type { BlocksService } from '../../block-builder/blocks.service';
import type { ResolvedOpenCloudCmsOptions } from '../../options';
import type { ContentRegistry } from '../../registry.service';
import { readGuide, type AgentToolRegistry } from '../registry';
import type { AgentTool } from '../types';

export interface OverviewToolDeps {
  options: ResolvedOpenCloudCmsOptions;
  registry: ContentRegistry;
  blocks: BlocksService;
  tools: AgentToolRegistry;
}

export function overviewTools(d: OverviewToolDeps): AgentTool<any>[] {
  const getOverview: AgentTool<z.ZodObject<{}>> = {
    name: 'get_overview',
    description:
      'Summary of this OpenCloudCMS project: whether the schema may be edited, locales, content groups, content types, block names (with settings.content-types) and the tools you may call. ' +
      'Call this first; it takes no input.',
    input: z.object({}),
    permissions: [],
    write: false,
    async run(_input, ctx) {
      // Block names only for users who may list blocks (list_blocks and the REST API need settings.content-types).
      let blocks: string[] | undefined;
      if (ctx.user.permissions.includes('settings.content-types')) {
        try {
          blocks = (await d.blocks.list()).data.map((b) => b.name);
        } catch {
          blocks = []; // Block files that do not load must not hide the rest of the overview.
        }
      }
      return {
        schemaEditable: d.options.schemaEditable,
        locales: d.options.config.locales,
        defaultLocale: d.options.config.defaultLocale,
        groups: d.registry.groups(),
        contentTypes: d.registry.list().map((t) => ({
          id: t.id,
          apiId: t.apiId,
          displayName: t.displayName,
          group: t.group ?? null,
          private: !!t.private,
          core: d.registry.isCore(t.apiId),
          fieldCount: t.fields.length,
        })),
        ...(blocks ? { blocks } : {}),
        tools: d.tools.available(ctx).map((t) => t.name),
      };
    },
  };

  const getGuide: AgentTool<z.ZodObject<{}>> = {
    name: 'get_guide',
    description: 'The project guide for agents (same text as AGENTS.md): schema-as-code rules, the plan → apply flow, drafts only, where code lives. It takes no input.',
    input: z.object({}),
    permissions: [],
    write: false,
    async run() {
      return { markdown: readGuide() };
    },
  };

  return [getOverview, getGuide];
}
