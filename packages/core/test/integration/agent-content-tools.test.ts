import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, defineContentType, f, type Permission } from '@opencloudcms/schema';
import { CustomerService, UserService } from '@opencloudcms/oauth2';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';
import { AgentToolRegistry, EntriesService, SchemaBuilderService, defineHooks, type AgentContext, type HookActor } from '../../src';

const product = defineContentType({
  id: 'ct_agcprd',
  apiId: 'product',
  displayName: 'Product',
  fields: { name: f.text({ id: 'fld_agcp01' }), note: f.text({ id: 'fld_agcp02' }) },
});
const article = defineContentType({
  id: 'ct_agcart',
  apiId: 'article',
  displayName: 'Article',
  review: true,
  fields: { title: f.text({ id: 'fld_agca01', required: true }) },
} as any);
const gadget = defineContentType({
  id: 'ct_agcgdg',
  apiId: 'gadget',
  displayName: 'Gadget',
  fields: { name: f.text({ id: 'fld_agcg01' }), slug: f.slug({ id: 'fld_agcg02', pattern: '{name}' }) },
  detailPage: { path: '/gadgets/{slug}', slugField: 'slug' },
});
const row = defineContentType({ id: 'ct_agcrow', apiId: 'row', displayName: 'Row', fields: { label: f.text({ id: 'fld_agcr01', indexed: true }) } });

describe('agent entry, page and customer tools', () => {
  let t: CoreTestApp;
  let tools: AgentToolRegistry;
  let userId = '';
  const actors: HookActor[] = [];

  const ctx = (o: { allowPublish?: boolean; allowDelete?: boolean; permissions?: Permission[] } = {}): AgentContext => ({
    user: { id: userId, email: 'agent@x.io', name: 'Agent', locale: null, groups: [], permissions: o.permissions ?? [...PERMISSIONS], isSuperAdmin: false },
    apiKey: { id: randomUUID(), allowPublish: o.allowPublish ?? false, allowDelete: o.allowDelete ?? false },
    requestId: randomUUID(),
  });
  const call = (name: string, input: unknown, c = ctx()) => tools.call(name, input, c) as Promise<any>;

  beforeAll(async () => {
    t = await createCoreTestApp({
      hooks: [defineHooks('product', { beforeCreate: (_d, c) => void actors.push(c.actor) })],
    });
    tools = t.app.get(AgentToolRegistry);
    for (const def of [product, article, row, gadget]) await t.app.get(SchemaBuilderService).apply({ upsert: def });
    userId = (await t.app.get(UserService).create({ email: 'agent@example.com', name: 'Agent', password: 'correct horse battery' })).id;
    const entries = t.app.get(EntriesService);
    for (let i = 0; i < 30; i++) await entries.create('row', { label: `r${i}` });
    await entries.create('opencloudcmsPage', { title: 'Home', path: '/' });
  }, 120_000);
  afterAll(async () => {
    await t?.close();
  });

  it('create_entry makes a draft only, with an admin actor', async () => {
    const r = await call('create_entry', { apiId: 'product', data: { name: 'Lamp' } });
    const id = r.data.documentId;
    expect(r.data.status).toBe('draft');
    expect(actors.at(-1)).toEqual({ kind: 'admin', id: userId });
    const published = await call('list_entries', { apiId: 'product', status: 'published' });
    expect(published.data.find((x: any) => x.documentId === id)).toBeUndefined();
    const drafts = await call('list_entries', { apiId: 'product' });
    expect(drafts.data.find((x: any) => x.documentId === id)).toMatchObject({ title: 'Lamp', status: 'draft' });
  });

  it('create_entry and update_entry return the page-save warnings, like the admin REST', async () => {
    const r = await call('create_entry', { apiId: 'opencloudcmsPage', data: { title: 'Hides', path: '/gadgets/hidden' } });
    expect(r.warnings).toEqual([
      { code: 'page_hides_detail', message: 'This page hides /gadgets/{slug} for slug "hidden"', apiId: 'gadget', path: '/gadgets/{slug}', value: 'hidden' },
    ]);
    const u = await call('update_entry', { apiId: 'opencloudcmsPage', documentId: r.data.documentId, data: { title: 'Hides 2' } });
    expect(u.warnings?.[0]?.code).toBe('page_hides_detail');
    const plain = await call('create_entry', { apiId: 'opencloudcmsPage', data: { title: 'Plain', path: '/agc-plain' } });
    expect(plain.warnings).toBeUndefined();
    expect((await call('create_entry', { apiId: 'product', data: { name: 'No warnings' } })).warnings).toBeUndefined();
  });

  it('update_entry then get_entry shows the change', async () => {
    const id = (await call('create_entry', { apiId: 'product', data: { name: 'Chair' } })).data.documentId;
    await call('update_entry', { apiId: 'product', documentId: id, data: { note: 'oak' } });
    const r = await call('get_entry', { apiId: 'product', documentId: id });
    expect(r.data).toMatchObject({ name: 'Chair', note: 'oak' });
    const v = await call('get_entry_versions', { apiId: 'product', documentId: id });
    expect(Array.isArray(v.data)).toBe(true);
  });

  it('list_entries defaults to 20 of 30 with total and reduced items; limit 500 is validation_failed', async () => {
    const r = await call('list_entries', { apiId: 'row' });
    expect(r.data).toHaveLength(20);
    expect(r.total).toBe(30);
    expect(Object.keys(r.data[0]).sort()).toEqual(['documentId', 'status', 'title', 'updatedAt']);
    const page2 = await call('list_entries', { apiId: 'row', limit: 20, offset: 20 });
    expect(page2.data).toHaveLength(10);
    const filtered = await call('list_entries', { apiId: 'row', filter: { label: 'r7' } });
    expect(filtered.total).toBe(1);
    await expect(call('list_entries', { apiId: 'row', limit: 500 })).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('unknown ids and types are not_found', async () => {
    await expect(call('get_entry', { apiId: 'product', documentId: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(call('update_entry', { apiId: 'product', documentId: 'nope', data: {} })).rejects.toMatchObject({ code: 'not_found' });
    await expect(call('get_entry_versions', { apiId: 'product', documentId: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(call('list_entries', { apiId: 'ghost' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(call('get_customer', { id: '123' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(call('get_customer', { id: randomUUID() })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('publish_entry and delete_entry need the key flags', async () => {
    const names = (c: AgentContext) => tools.available(c).map((x) => x.name);
    expect(names(ctx())).not.toContain('publish_entry');
    expect(names(ctx())).not.toContain('delete_entry');
    expect(names(ctx({ allowPublish: true, permissions: ['content.read', 'content.update'] }))).not.toContain('publish_entry');
    const c = ctx({ allowPublish: true, allowDelete: true });
    expect(names(c)).toEqual(expect.arrayContaining(['publish_entry', 'delete_entry']));
    const id = (await call('create_entry', { apiId: 'product', data: { name: 'Desk' } })).data.documentId;
    await expect(call('publish_entry', { apiId: 'product', documentId: id })).rejects.toMatchObject({ code: 'forbidden' });
    await call('publish_entry', { apiId: 'product', documentId: id }, c);
    const pub = await call('get_entry', { apiId: 'product', documentId: id, status: 'published' });
    expect(pub.data.status).toBe('published');
    await call('delete_entry', { apiId: 'product', documentId: id }, c);
    await expect(call('get_entry', { apiId: 'product', documentId: id })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('submit_entry follows the workflow', async () => {
    const id = (await call('create_entry', { apiId: 'article', data: { title: 'Hello' } })).data.documentId;
    const r = await call('submit_entry', { apiId: 'article', documentId: id });
    expect(r.data.workflow.state).toBe('in_review');
    await expect(call('submit_entry', { apiId: 'article', documentId: id })).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('get_page_by_path, list_base_pages and check_page_blocks', async () => {
    const home = await call('get_page_by_path', { path: '/' });
    expect(home.data).toMatchObject({ title: 'Home', path: '/', status: 'draft' });
    await expect(call('get_page_by_path', { path: '/missing' })).rejects.toMatchObject({ code: 'not_found' });
    expect(Array.isArray((await call('list_base_pages', {})).data)).toBe(true);
    expect(Array.isArray((await call('check_page_blocks', {})).data)).toBe(true);
  });

  it('list_customers, get_customer, update_customer disables, revokes sessions and audits', async () => {
    const customers = t.app.get(CustomerService);
    const c = await customers.createWithIdentifier({ kind: 'email', value: 'zed@example.com', name: 'Zed' }, true);
    const now = new Date();
    const later = new Date(Date.now() + 3600_000);
    await t.db
      .insertInto('auth_customer_sessions')
      .values({ id_hash: `cs-${randomUUID()}`, customer_id: c.id, idle_expires_at: later, absolute_expires_at: later, created_at: now, last_seen_at: now })
      .execute();
    const list = await call('list_customers', { q: 'zed' });
    expect(list.total).toBe(1);
    expect(list.data[0].id).toBe(c.id);
    await expect(call('list_customers', { limit: 101 })).rejects.toMatchObject({ code: 'validation_failed' });
    expect((await call('get_customer', { id: c.id })).name).toBe('Zed');

    const r = await call('update_customer', { id: c.id, status: 'disabled' });
    expect(r.status).toBe('disabled');
    const sessions = await t.db.selectFrom('auth_customer_sessions').select('id_hash').where('customer_id', '=', c.id).execute();
    expect(sessions).toHaveLength(0);
    const audit = await t.db.selectFrom('auth_audit_events').selectAll().where('type', '=', 'customer.update').execute();
    expect(audit).toHaveLength(1);
    const meta = typeof audit[0].meta === 'string' ? JSON.parse(audit[0].meta) : audit[0].meta;
    expect(audit[0].actor_id).toBe(userId);
    expect(meta).toMatchObject({ customerId: c.id, status: { from: 'active', to: 'disabled' } });
    await expect(call('update_customer', { id: c.id })).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
