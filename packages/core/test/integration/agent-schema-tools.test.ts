import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, defineContentType, f, type ContentTypeDefinition } from '@opencloudcms/schema';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';
import { AgentToolRegistry, ContentRegistry, SchemaBuilderService, SchemaWriteQueue, TaxonomyService, type AgentContext } from '../../src';

const product = defineContentType({
  id: 'ct_agprod1',
  apiId: 'product',
  displayName: 'Product',
  fields: { name: f.text({ id: 'fld_agp001' }), note: f.text({ id: 'fld_agp002' }) },
});
const extraField = (name: string, id: string) =>
  defineContentType({ id: 'ct_tmp', apiId: 'tmp', displayName: 'Tmp', fields: { [name]: f.text({ id }) } }).fields[0];
const withField = (name: string, id: string): ContentTypeDefinition => ({ ...product, fields: [...product.fields, extraField(name, id)] });

const ctx = (apiKey: AgentContext['apiKey'] = { id: randomUUID(), allowPublish: false, allowDelete: false }): AgentContext => ({
  user: { id: randomUUID(), email: 'agent@x.io', name: 'Agent', locale: null, groups: [], permissions: [...PERMISSIONS], isSuperAdmin: true },
  apiKey,
  requestId: randomUUID(),
});

describe('agent schema tools (schemaEditable)', () => {
  let t: CoreTestApp;
  let tools: AgentToolRegistry;

  beforeAll(async () => {
    t = await createCoreTestApp({ schemaEditable: true });
    tools = t.app.get(AgentToolRegistry);
    await t.app.get(SchemaBuilderService).apply({ upsert: product });
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('get_overview lists product and schemaEditable', async () => {
    const o = (await tools.call('get_overview', {}, ctx())) as any;
    expect(o.schemaEditable).toBe(true);
    expect(o.contentTypes.map((c: any) => c.apiId)).toContain('product');
    expect(o.tools).toContain('apply_content_type_change');
  });

  it('plan then apply adds a field', async () => {
    const def = withField('sku', 'fld_agp003');
    const plan = (await tools.call('plan_content_type_change', { definition: def }, ctx())) as any;
    expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.archives).toBe(false);
    const c = ctx();
    const r = (await tools.call('apply_content_type_change', { definition: def, planHash: plan.planHash }, c)) as any;
    expect(r.migrationFile).toBeTruthy();
    expect(fs.existsSync(path.join(t.root, r.migrationFile))).toBe(true);
    expect(t.app.get(ContentRegistry).get('product').fields.map((x) => x.name)).toContain('sku');
    const rows = await t.db.selectFrom('auth_audit_events').selectAll().where('type', '=', 'agent.tool_call').execute();
    const row = rows.find((x: any) => x.actor_id === c.user.id) as any;
    const meta = typeof row.meta === 'string' ? JSON.parse(row.meta) : row.meta;
    expect(meta).toMatchObject({ tool: 'apply_content_type_change', apiKeyId: c.apiKey!.id });
    expect(meta.targets).toContain('product');
  });

  it('apply with a hash from an older definition is plan_stale', async () => {
    const older = (await tools.call('plan_content_type_change', { definition: withField('color', 'fld_agp004') }, ctx())) as any;
    const def = { ...withField('size', 'fld_agp005'), fields: [...t.app.get(ContentRegistry).get('product').fields, extraField('size', 'fld_agp005')] };
    await expect(tools.call('apply_content_type_change', { definition: def, planHash: older.planHash }, ctx())).rejects.toMatchObject({ code: 'plan_stale' });
  });

  it('a save queued between plan and apply makes the plan stale and keeps the other field', async () => {
    const current = t.app.get(ContentRegistry).get('product');
    const agentDef = { ...current, fields: [...current.fields, extraField('weight', 'fld_agp006')] };
    const plan = (await tools.call('plan_content_type_change', { definition: agentDef }, ctx())) as any;
    // Hold the schema queue, queue an admin-UI save adding "height", then the agent's apply behind it.
    const queue = t.app.get(SchemaWriteQueue);
    let release!: () => void;
    const held = queue.run(() => new Promise<void>((r) => (release = r)));
    const admin = t.app.get(SchemaBuilderService).apply({ upsert: { ...current, fields: [...current.fields, extraField('height', 'fld_agp007')] } });
    const agent = tools.call('apply_content_type_change', { definition: agentDef, planHash: plan.planHash }, ctx()).catch((e) => e);
    await new Promise((r) => setTimeout(r, 500)); // an unqueued plan check would run now, against the old files
    release();
    await held;
    await admin;
    expect(await agent).toMatchObject({ code: 'plan_stale' });
    const names = t.app.get(ContentRegistry).get('product').fields.map((x) => x.name);
    expect(names).toContain('height');
    expect(names).not.toContain('weight');
  });

  it('get_overview lists block names only with settings.content-types', async () => {
    const full = (await tools.call('get_overview', {}, ctx())) as any;
    expect(Array.isArray(full.blocks)).toBe(true);
    const reader = ctx();
    reader.user = { ...reader.user, permissions: ['content.read'], isSuperAdmin: false };
    const o = (await tools.call('get_overview', {}, reader)) as any;
    expect(o.blocks).toBeUndefined();
    expect(o.contentTypes.map((c: any) => c.apiId)).toContain('product');
  });

  it('removing a field archives and needs allowDelete', async () => {
    const current = t.app.get(ContentRegistry).get('product');
    const def = { ...current, fields: current.fields.filter((x) => x.name !== 'note') };
    const plan = (await tools.call('plan_content_type_change', { definition: def }, ctx())) as any;
    expect(plan.archives).toBe(true);
    await expect(tools.call('apply_content_type_change', { definition: def, planHash: plan.planHash }, ctx())).rejects.toMatchObject({
      code: 'archive_not_allowed',
    });
    expect(t.app.get(ContentRegistry).get('product').fields.map((x) => x.name)).toContain('note');
    await tools.call('apply_content_type_change', { definition: def, planHash: plan.planHash }, ctx({ id: randomUUID(), allowPublish: false, allowDelete: true }));
    expect(t.app.get(ContentRegistry).get('product').fields.map((x) => x.name)).not.toContain('note');
  });

  it('new_ids returns fresh ids', async () => {
    const r = (await tools.call('new_ids', { fields: 3 }, ctx())) as any;
    expect(r.contentType).toMatch(/^ct_/);
    expect(r.fields).toHaveLength(3);
  });

  it('taxonomy tools list and create terms', async () => {
    await t.app.get(TaxonomyService).create({ slug: 'colors', name: 'Colors' });
    expect(((await tools.call('list_taxonomies', {}, ctx())) as any[]).map((x) => x.slug)).toContain('colors');
    await tools.call('create_term', { taxonomy: 'colors', slug: 'red', name: { en: 'Red' } }, ctx());
    expect(((await tools.call('list_terms', { taxonomy: 'colors' }, ctx())) as any[]).map((x) => x.slug)).toEqual(['red']);
    await expect(tools.call('create_term', { taxonomy: 'colors', slug: 'blue', name: { en: 'Blue' }, parentId: 'not-a-uuid' }, ctx())).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect(((await tools.call('list_terms', { taxonomy: 'colors' }, ctx())) as any[]).map((x) => x.slug)).toEqual(['red']);
  });
});

describe('agent schema tools (schemaEditable off)', () => {
  let t: CoreTestApp;
  beforeAll(async () => {
    t = await createCoreTestApp({ schemaEditable: false });
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('schema write tools are not available', () => {
    const names = t.app.get(AgentToolRegistry).available(ctx()).map((x) => x.name);
    for (const n of ['plan_content_type_change', 'apply_content_type_change', 'new_ids', 'save_block', 'delete_block']) expect(names).not.toContain(n);
    expect(names).toContain('get_overview');
    expect(names).toContain('list_blocks');
  });
});
