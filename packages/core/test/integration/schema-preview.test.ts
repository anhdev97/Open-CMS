import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineContentType, f, type ContentTypeDefinition } from '@opencloudcms/schema';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';
import { SchemaBuilderService, TaxonomyService, OPENCLOUDCMS_OPTIONS, BlocksService } from '../../src';

const base = defineContentType({
  id: 'ct_prevw01',
  apiId: 'widget',
  displayName: 'Widget',
  fields: { name: f.text({ id: 'fld_pv0001' }), note: f.text({ id: 'fld_pv0002' }) },
});

describe('SchemaBuilderService.preview archives and planHash', () => {
  let t: CoreTestApp;
  let builder: SchemaBuilderService;

  beforeAll(async () => {
    t = await createCoreTestApp();
    builder = t.app.get(SchemaBuilderService);
    await builder.apply({ upsert: base });
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('dropping a field archives', async () => {
    const next = { ...base, fields: base.fields.slice(0, 1) } as ContentTypeDefinition;
    const r = await builder.preview({ upsert: next });
    expect(r.archives).toBe(true);
    expect(r.planHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('removing a type archives', async () => {
    expect((await builder.preview({ removeId: base.id })).archives).toBe(true);
  });

  it('adding a field does not archive', async () => {
    const next = { ...base, fields: [...base.fields, ...defineContentType({ id: 'ct_x', apiId: 'x', displayName: 'X', fields: { extra: f.text({ id: 'fld_pv0003' }) } }).fields] } as ContentTypeDefinition;
    expect((await builder.preview({ upsert: next })).archives).toBe(false);
  });

  it('same change a second apart has the same planHash', async () => {
    const next = { ...base, fields: [...base.fields, ...defineContentType({ id: 'ct_x', apiId: 'x', displayName: 'X', fields: { extra: f.text({ id: 'fld_pv0003' }) } }).fields] } as ContentTypeDefinition;
    const a = await builder.preview({ upsert: next });
    await new Promise((r) => setTimeout(r, 1100));
    const b = await builder.preview({ upsert: next });
    expect(b.planHash).toBe(a.planHash);
  });

  it('exports the seams from the global module', () => {
    expect(t.app.get(TaxonomyService)).toBeDefined();
    expect(t.app.get(BlocksService)).toBeDefined();
    expect(t.app.get(OPENCLOUDCMS_OPTIONS)).toBeDefined();
    expect(() => t.app.get(TaxonomyService)).not.toThrow();
  });
});
