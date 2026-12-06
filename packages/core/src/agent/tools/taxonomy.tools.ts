import { z } from 'zod';
import type { TaxonomyService } from '../../taxonomy.service';
import type { AgentTool } from '../types';

export function taxonomyTools(taxonomy: TaxonomyService): AgentTool<any>[] {
  const listInput = z.object({});
  const termsInput = z.object({ taxonomy: z.string().min(1).describe('Taxonomy slug, from list_taxonomies') });
  const createInput = z.object({
    taxonomy: z.string().min(1).describe('Taxonomy slug, from list_taxonomies'),
    slug: z.string().min(1).describe('Term slug, kebab-case, unique in the taxonomy'),
    name: z.record(z.string()).describe('Label per locale, e.g. { "en": "Red" }'),
    parentId: z.string().uuid().optional().describe('id (a UUID) of the parent term, for a tree'),
    sortOrder: z.number().int().optional(),
  });

  const list: AgentTool<typeof listInput> = {
    name: 'list_taxonomies',
    description: 'Lists the taxonomies (slug, name). It takes no input.',
    input: listInput,
    permissions: ['content.read'],
    write: false,
    run: () => taxonomy.list(),
  };
  const terms: AgentTool<typeof termsInput> = {
    name: 'list_terms',
    description: 'Lists the terms of one taxonomy in sort order. Pass the taxonomy slug.',
    input: termsInput,
    permissions: ['content.read'],
    write: false,
    run: (i) => taxonomy.terms(i.taxonomy),
  };
  const create: AgentTool<typeof createInput> = {
    name: 'create_term',
    description:
      'Adds a term to an existing taxonomy. Pass the taxonomy slug, a kebab-case term slug and the label per locale; parentId nests it under another term.',
    input: createInput,
    permissions: ['content.update'],
    write: true,
    run: (i) => taxonomy.createTerm(i.taxonomy, { slug: i.slug, name: i.name, parentId: i.parentId, sortOrder: i.sortOrder }),
  };
  return [list, terms, create];
}
