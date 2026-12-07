import type { AuditService, CustomerService, CustomerSessionsRevoker } from '@opencloudcms/oauth2';
import type { BlocksService } from '../block-builder/blocks.service';
import type { EntriesService } from '../entries.service';
import type { PagesService } from '../pages/pages.service';
import type { ResolvedOpenCloudCmsOptions } from '../options';
import type { ContentRegistry } from '../registry.service';
import type { SchemaBuilderService } from '../schema-builder';
import type { TaxonomyService } from '../taxonomy.service';
import { AgentToolRegistry } from './registry';
import { blockTools } from './tools/blocks.tools';
import { customerTools } from './tools/customers.tools';
import { entryTools } from './tools/entries.tools';
import { overviewTools } from './tools/overview.tools';
import { pageTools } from './tools/pages.tools';
import { schemaTools } from './tools/schema.tools';
import { taxonomyTools } from './tools/taxonomy.tools';

export { AgentToolError, toAgentToolError } from './errors';
export { AgentToolRegistry, readGuide } from './registry';
export type { AgentContext, AgentTool } from './types';

export interface CoreAgentToolDeps {
  options: ResolvedOpenCloudCmsOptions;
  audit: AuditService;
  registry: ContentRegistry;
  builder: SchemaBuilderService;
  blocks: BlocksService;
  taxonomy: TaxonomyService;
  entries: EntriesService;
  pages: PagesService;
  customers: CustomerService;
  revoker: CustomerSessionsRevoker;
}

/** The registry with core's tools (overview, schema, blocks, taxonomy, entries, pages, customers). */
export function createAgentToolRegistry(d: CoreAgentToolDeps): AgentToolRegistry {
  const tools = new AgentToolRegistry(d.options, d.audit);
  tools.register(
    ...overviewTools({ options: d.options, registry: d.registry, blocks: d.blocks, tools }),
    ...schemaTools({ registry: d.registry, builder: d.builder }),
    ...blockTools(d.blocks),
    ...taxonomyTools(d.taxonomy),
    ...entryTools({ entries: d.entries, registry: d.registry }),
    ...pageTools(d.pages),
    ...customerTools({ customers: d.customers, revoker: d.revoker, audit: d.audit }),
  );
  return tools;
}
