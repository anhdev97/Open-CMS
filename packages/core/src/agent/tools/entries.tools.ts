import { z } from 'zod';
import type { ContentTypeDefinition } from '@opencloudcms/schema';
import type { EntriesService } from '../../entries.service';
import type { ContentRegistry } from '../../registry.service';
import type { AgentContext, AgentTool } from '../types';

const apiId = z.string().min(1).describe('Content type apiId, from get_overview or list_content_types');
const documentId = z.string().min(1).describe('The entry documentId (a UUID), from list_entries or create_entry');
const locale = z.string().min(1).optional().describe('Locale code, e.g. "en-US"; default: the default locale');
const data = z.record(z.unknown()).describe('Field values by field name, as get_content_type describes them');

/** The field the admin shows as an entry's title: the first text or slug field. */
const titleFieldOf = (def: ContentTypeDefinition) => def.fields.find((f) => f.kind === 'text' || f.kind === 'slug')?.name;

const actorOf = (ctx: AgentContext) => ({ kind: 'admin' as const, id: ctx.user.id });

export function entryTools(d: { entries: EntriesService; registry: ContentRegistry }): AgentTool<any>[] {
  const { entries, registry } = d;

  const listInput = z.object({
    apiId,
    status: z.enum(['draft', 'published']).optional().describe('Default "draft": the working copies; "published": what the website serves'),
    locale,
    filter: z
      .record(z.string())
      .optional()
      .describe('Equality filters by field name (indexed fields), e.g. { "path": "/" }; "documentId[in]": comma-separated documentIds (the only [in] filter)'),
    sort: z.string().optional().describe('"<field>:asc|desc"; createdAt, updatedAt, publishedAt or an indexed field'),
    limit: z.number().int().min(1).max(100).default(20).describe('1-100, default 20'),
    offset: z.number().int().min(0).default(0),
  });
  const getInput = z.object({
    apiId,
    documentId,
    status: z.enum(['draft', 'published']).optional().describe('Default "draft"'),
    locale,
  });
  const idInput = z.object({ apiId, documentId });
  const createInput = z.object({ apiId, data, locale });
  const updateInput = z.object({ apiId, documentId, data: data.describe('Only the fields to change, by field name'), locale });

  const list: AgentTool<typeof listInput> = {
    name: 'list_entries',
    description:
      'Lists entries of one content type: { data: [{ documentId, title, status, updatedAt }], total }. Drafts by default; ' +
      'use get_entry for the full values. Pages are entries of "opencloudcmsPage". limit is 1-100 (default 20); page with offset.',
    input: listInput,
    permissions: ['content.read'],
    write: false,
    run: async (i) => {
      const def = registry.get(i.apiId);
      const title = titleFieldOf(def);
      const r = await entries.list(i.apiId, {
        status: i.status ?? 'draft',
        locale: i.locale,
        filter: i.filter ?? {},
        sort: i.sort,
        limit: i.limit,
        offset: i.offset,
      });
      return {
        data: r.data.map((e) => ({
          documentId: e.documentId,
          title: title && typeof e[title] === 'string' ? e[title] : null,
          status: e.status,
          updatedAt: e.updatedAt,
        })),
        total: r.meta.total,
      };
    },
  };
  const get: AgentTool<typeof getInput> = {
    name: 'get_entry',
    description: 'Returns one entry with all its field values ({ data }). The draft by default; status "published" reads the live copy.',
    input: getInput,
    permissions: ['content.read'],
    write: false,
    run: (i) => entries.get(i.apiId, i.documentId, i.status ?? 'draft', i.locale),
  };
  const versions: AgentTool<typeof idInput> = {
    name: 'get_entry_versions',
    description: 'Lists the published versions of an entry ({ data: [{ id, createdAt }] }), newest first.',
    input: idInput,
    permissions: ['content.read'],
    write: false,
    run: (i) => entries.versions(i.apiId, i.documentId),
  };
  const create: AgentTool<typeof createInput> = {
    name: 'create_entry',
    description:
      'Creates a draft entry (never published) and returns it ({ data }, with its documentId). data holds field values by ' +
      'name; locale sets the translation written (default locale when omitted). To make a page, use apiId "opencloudcmsPage"; ' +
      'a page whose path hides a detail page also returns warnings.',
    input: createInput,
    permissions: ['content.create'],
    write: true,
    run: async (i, ctx) => entries.withPageWarnings(i.apiId, await entries.create(i.apiId, i.data, i.locale, { actor: actorOf(ctx) })),
  };
  const update: AgentTool<typeof updateInput> = {
    name: 'update_entry',
    description:
      'Changes the draft of an entry: only the fields in data are written, in locale (default locale when omitted). ' +
      'The published copy is unchanged until someone publishes. An entry in review is locked (in_review_locked).',
    input: updateInput,
    permissions: ['content.update'],
    write: true,
    run: async (i, ctx) =>
      entries.withPageWarnings(i.apiId, await entries.update(i.apiId, i.documentId, i.data, i.locale, ctx.user, { actor: actorOf(ctx) })),
  };
  const submit: AgentTool<typeof idInput> = {
    name: 'submit_entry',
    description: 'Submits a draft for review (types with review on). Returns the draft with its workflow state; a reviewer publishes it.',
    input: idInput,
    permissions: ['content.submit'],
    write: true,
    run: (i, ctx) => entries.transition(i.apiId, i.documentId, 'submit', ctx.user),
  };
  const publish: AgentTool<typeof idInput> = {
    name: 'publish_entry',
    description: 'Publishes the current draft of an entry so the website serves it. Returns the published entry ({ data }).',
    input: idInput,
    permissions: ['content.publish'],
    requires: { allowPublish: true },
    write: true,
    run: (i, ctx) => entries.publish(i.apiId, i.documentId, ctx.user, 'publish'),
  };
  const remove: AgentTool<typeof idInput> = {
    name: 'delete_entry',
    description: 'Deletes an entry: its draft and its published copy, so the website stops serving it. Cannot be undone.',
    input: idInput,
    permissions: ['content.delete'],
    requires: { allowDelete: true },
    write: true,
    run: (i, ctx) => entries.remove(i.apiId, i.documentId, { actor: actorOf(ctx) }),
  };
  return [list, get, versions, create, update, submit, publish, remove];
}
