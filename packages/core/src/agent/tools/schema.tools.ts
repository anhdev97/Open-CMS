import { z } from 'zod';
import { FIELD_KINDS, newId, type ContentTypeDefinition } from '@opencloudcms/schema';
import type { ContentRegistry } from '../../registry.service';
import type { SchemaBuilderService } from '../../schema-builder';
import { AgentToolError } from '../errors';
import type { AgentTool } from '../types';

const localized = z.union([z.string(), z.record(z.string())]);

const field = z
  .object({
    id: z.string().min(1).describe('Stable field id "fld_…" (from new_ids for a new field; keep it for an existing one)'),
    name: z.string().min(1).describe('camelCase field name'),
    kind: z.enum(FIELD_KINDS as unknown as [string, ...string[]]),
    required: z.boolean().default(false),
    localizable: z.boolean().default(false),
    indexed: z.boolean().default(false),
    unique: z.boolean().default(false),
    options: z.record(z.unknown()).default({}).describe('Options of the field kind, as get_content_type shows them'),
  })
  .passthrough();

const definition = z
  .object({
    id: z.string().min(1).describe('Stable type id "ct_…" (from new_ids for a new type; keep it for an existing one)'),
    apiId: z.string().min(1).describe('camelCase API id, e.g. "product"'),
    displayName: localized,
    group: z.string().optional(),
    fields: z.array(field),
  })
  .passthrough()
  .describe('The whole content type definition after the change (start from get_content_type)');

const change = {
  definition: definition.optional(),
  removeId: z.string().optional().describe('id ("ct_…") of a content type to remove (archive); instead of definition'),
};

type Change = { definition?: z.infer<typeof definition>; removeId?: string };

function toChange(i: Change): { upsert?: ContentTypeDefinition; removeId?: string } {
  if (!!i.definition === !!i.removeId) {
    throw new AgentToolError('validation_failed', 'Pass exactly one of definition or removeId', [{ path: [], message: 'definition xor removeId' }]);
  }
  return i.definition ? { upsert: i.definition as unknown as ContentTypeDefinition } : { removeId: i.removeId };
}

export interface SchemaToolDeps {
  registry: ContentRegistry;
  builder: SchemaBuilderService;
}

export function schemaTools(d: SchemaToolDeps): AgentTool<any>[] {
  const listInput = z.object({});
  const getInput = z.object({ apiId: z.string().min(1) });
  const idsInput = z.object({ fields: z.number().int().min(1).max(100).default(20).describe('How many field ids (default 20)') });
  const planInput = z.object(change);
  const applyInput = z.object({ ...change, planHash: z.string().min(1).describe('planHash returned by plan_content_type_change for this exact change') });

  const list: AgentTool<typeof listInput> = {
    name: 'list_content_types',
    description: 'Lists every content type with its full definition (fields, kinds, options). It takes no input.',
    input: listInput,
    permissions: [],
    write: false,
    run: async () => d.registry.list(),
  };
  const get: AgentTool<typeof getInput> = {
    name: 'get_content_type',
    description: 'Returns the full definition of one content type. Pass its apiId; use the result as the starting point of a change.',
    input: getInput,
    permissions: [],
    write: false,
    run: async (i) => d.registry.get(i.apiId),
  };
  const ids: AgentTool<typeof idsInput> = {
    name: 'new_ids',
    description: 'Returns a fresh content type id and field ids. Use them for new types and new fields; never invent ids or reuse an id for another field.',
    input: idsInput,
    permissions: ['settings.content-types'],
    requires: { schemaEditable: true },
    write: false,
    run: async (i) => ({ contentType: newId('ct'), fields: Array.from({ length: i.fields }, () => newId('fld')) }),
  };
  const plan: AgentTool<typeof planInput> = {
    name: 'plan_content_type_change',
    description:
      'Dry run of a content type change: returns the summary, warnings, SQL, whether it archives data, and a planHash. Changes nothing. ' +
      'Pass either the whole new definition (create or update) or removeId; then call apply_content_type_change with the same input and the planHash.',
    input: planInput,
    permissions: ['settings.content-types'],
    requires: { schemaEditable: true },
    write: false,
    run: (i) => d.builder.preview(toChange(i)),
  };
  const apply: AgentTool<typeof applyInput> = {
    name: 'apply_content_type_change',
    description:
      'Applies a content type change: writes the schema file and a migration, runs it and reloads the types. ' +
      'Call plan_content_type_change first and pass the same definition or removeId with its planHash; a different change or a changed project gives plan_stale. ' +
      'Changes that drop a field or a type archive data and need an API key that allows deletes.',
    input: applyInput,
    permissions: ['settings.content-types'],
    requires: { schemaEditable: true },
    write: true,
    async run(i, ctx) {
      const c = toChange(i);
      const now = await d.builder.preview(c);
      if (!now || now.planHash !== i.planHash) {
        throw new AgentToolError('plan_stale', 'The plan no longer matches this change; call plan_content_type_change again and review it');
      }
      if (now.archives && !ctx.apiKey?.allowDelete) {
        throw new AgentToolError('archive_not_allowed', 'This change archives a field or a content type, which needs an API key that allows deletes');
      }
      return d.builder.apply(c);
    },
  };
  return [list, get, ids, plan, apply];
}
