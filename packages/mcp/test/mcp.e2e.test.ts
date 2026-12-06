import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Global, Logger, Module } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ApiKeyService, UserService } from '@opencloudcms/oauth2';
import { createCoreTestApp, type CoreTestApp } from '../../core/test/support/core-app';
import { DEFAULT_MCP_RATE_LIMIT, MCP_RATE_LIMIT, McpModule } from '../src';

// The core test app runs core from source; the MCP package must inject the same AgentToolRegistry / options tokens.
vi.mock('@opencloudcms/core', async () => await import('../../core/src'));

const PW = 'correct horse battery staple';
const RATE_LIMIT = { limit: 10, windowSec: 60 };

@Global()
@Module({ providers: [{ provide: MCP_RATE_LIMIT, useValue: RATE_LIMIT }], exports: [MCP_RATE_LIMIT] })
class TestRateLimitModule {}

const article = {
  id: 'ct_mcpart1',
  apiId: 'article',
  displayName: 'Article',
  fields: [{ id: 'fld_mcpa01', name: 'title', kind: 'text', required: true }],
};

async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'mcp-e2e', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${url}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

/** `structuredContent` of a successful call, or the parsed error JSON of an `isError` call. */
const payload = (r: any) => (r.isError ? JSON.parse(r.content[0].text) : r.structuredContent);

describe('@opencloudcms/mcp over Streamable HTTP', () => {
  let t: CoreTestApp;
  let adminToken = '';
  let editorId = '';
  let editorToken = '';
  let adminId = '';
  const clients: Client[] = [];
  const open = async (token: string) => {
    const c = await connect(t.url, token);
    clients.push(c);
    return c;
  };
  const newKey = async (userId: string, input: Parameters<ApiKeyService['create']>[1] = { name: 'agent' }) => {
    const u = await t.app.get(UserService).findById(userId);
    return (await t.app.get(ApiKeyService).create(userId, input, u!.permissions)).token;
  };

  beforeAll(async () => {
    t = await createCoreTestApp({ imports: [TestRateLimitModule, McpModule.forRoot({ enabled: true })] });
    const users = t.app.get(UserService);
    adminId = (await users.create({ email: 'admin@mcp.io', name: 'Admin', password: PW })).id;
    const contenter = (await t.db.selectFrom('auth_groups').select('id').where('key', '=', 'contenter').executeTakeFirstOrThrow()).id;
    editorId = (await users.create({ email: 'editor@mcp.io', name: 'Editor', password: PW, groupIds: [contenter] })).id;
    adminToken = await newKey(adminId);
    editorToken = await newKey(editorId);
  }, 120_000);
  afterAll(async () => {
    for (const c of clients) await c.close().catch(() => {});
    await t?.close();
  });

  it('the default rate limit is 120 calls per minute', () => {
    expect(DEFAULT_MCP_RATE_LIMIT).toEqual({ limit: 120, windowSec: 60 });
  });

  it('initialize, then tools/list has get_overview but not publish_entry (key without allowPublish)', async () => {
    const c = await open(adminToken);
    expect(c.getServerVersion()).toMatchObject({ name: 'opencloudcms' });
    const names = (await c.listTools()).tools.map((x) => x.name);
    expect(names).toContain('get_overview');
    expect(names).toContain('create_entry');
    expect(names).not.toContain('publish_entry');
    const overview = (await c.listTools()).tools.find((x) => x.name === 'get_overview')!;
    expect(overview.inputSchema.type).toBe('object');
  });

  it('plan → apply a new content type, create_entry, list_entries returns it', async () => {
    const c = await open(adminToken);
    const plan = payload(await c.callTool({ name: 'plan_content_type_change', arguments: { definition: article } }));
    expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
    const applied = await c.callTool({ name: 'apply_content_type_change', arguments: { definition: article, planHash: plan.planHash } });
    expect(applied.isError).toBeFalsy();
    const created = await c.callTool({ name: 'create_entry', arguments: { apiId: 'article', data: { title: 'Hello MCP' } } });
    expect(created.isError).toBeFalsy();
    const text = JSON.parse((created.content as any)[0].text);
    expect(text).toEqual(created.structuredContent);
    const id = (created.structuredContent as any).data.documentId;
    const list = payload(await c.callTool({ name: 'list_entries', arguments: { apiId: 'article' } }));
    expect(list.data.find((x: any) => x.documentId === id)).toMatchObject({ title: 'Hello MCP', status: 'draft' });
  });

  it('tool errors come back as isError with { code, message, issues }', async () => {
    const c = await open(adminToken);
    const r = await c.callTool({ name: 'list_entries', arguments: { apiId: 'article', limit: 500 } });
    expect(r.isError).toBe(true);
    expect(payload(r)).toMatchObject({ code: 'validation_failed', issues: expect.any(Array) });
    const missing = await c.callTool({ name: 'get_entry', arguments: { apiId: 'article', documentId: 'nope' } });
    expect(payload(missing)).toMatchObject({ code: 'not_found' });
  });

  it('the guide resource and the build_site prompt', async () => {
    const c = await open(adminToken);
    const res = await c.readResource({ uri: 'opencloudcms://guide' });
    expect(res.contents[0]).toMatchObject({ uri: 'opencloudcms://guide', mimeType: 'text/markdown' });
    expect(String((res.contents[0] as any).text).length).toBeGreaterThan(100);
    const prompt = await c.getPrompt({ name: 'build_site' });
    expect(JSON.stringify(prompt.messages)).toContain('get_overview');
  });

  it('narrowing the user\'s groups after the key exists removes tools; calling one is forbidden', async () => {
    const before = await open(editorToken);
    expect((await before.listTools()).tools.map((x) => x.name)).toContain('create_entry');
    const reviewer = (await t.db.selectFrom('auth_groups').select('id').where('key', '=', 'reviewer').executeTakeFirstOrThrow()).id;
    const admin = await t.app.get(UserService).findById(adminId);
    await t.app.get(UserService).update(editorId, { groupIds: [reviewer] }, { id: adminId, isSuperAdmin: true, permissions: admin!.permissions });
    const after = await open(editorToken);
    expect((await after.listTools()).tools.map((x) => x.name)).not.toContain('create_entry');
    const r = await after.callTool({ name: 'create_entry', arguments: { apiId: 'article', data: { title: 'x' } } });
    expect(r.isError).toBe(true);
    expect(payload(r)).toMatchObject({ code: 'forbidden' });
  });

  it('no Authorization → 401; GET and DELETE with a key → 405', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
    const anon = await fetch(`${t.url}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(init),
    });
    expect(anon.status).toBe(401);
    for (const method of ['GET', 'DELETE']) {
      const r = await fetch(`${t.url}/api/mcp`, { method, headers: { authorization: `Bearer ${adminToken}`, accept: 'text/event-stream' } });
      expect(r.status).toBe(405);
      expect((await r.json()).jsonrpc).toBe('2.0');
    }
  });

  it('a body over 1 MB → 413', async () => {
    const big = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_overview', arguments: { pad: 'x'.repeat(1_100_000) } } };
    const r = await fetch(`${t.url}/api/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(big),
    });
    expect(r.status).toBe(413);
  });

  it('per-key rate limit: the call over the limit is rate_limited, another key is not', async () => {
    const token = await newKey(adminId, { name: 'busy' });
    const c = await open(token);
    for (let i = 0; i < RATE_LIMIT.limit; i++) expect((await c.callTool({ name: 'get_overview', arguments: {} })).isError).toBeFalsy();
    const over = await c.callTool({ name: 'get_overview', arguments: {} });
    expect(over.isError).toBe(true);
    expect(payload(over)).toMatchObject({ code: 'rate_limited' });
    const other = await open(adminToken);
    expect((await other.callTool({ name: 'get_overview', arguments: {} })).isError).toBeFalsy();
  });
});

describe('@opencloudcms/mcp enablement', () => {
  const post = (url: string) =>
    fetch(`${url}/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  const cases: Array<[string, Parameters<typeof createCoreTestApp>[0], number]> = [
    ['forRoot({ enabled: false }) → 404', { imports: [McpModule.forRoot({ enabled: false })] }, 404],
    ['OPENCLOUDCMS_MCP=0 with schemaEditable → 404', { schemaEditable: true, env: { OPENCLOUDCMS_MCP: '0' }, imports: [McpModule.forRoot()] }, 404],
    ['schemaEditable false, no override → 404', { schemaEditable: false, imports: [McpModule.forRoot()] }, 404],
    ['OPENCLOUDCMS_MCP=1 with schemaEditable false → route exists (401 without a key)', { schemaEditable: false, env: { OPENCLOUDCMS_MCP: '1' }, imports: [McpModule.forRoot()] }, 401],
  ];
  for (const [name, opts, status] of cases) {
    it(name, async () => {
      const log = vi.spyOn(Logger.prototype, 'log');
      const t = await createCoreTestApp(opts);
      try {
        expect((await post(t.url)).status).toBe(status);
        const lines = log.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('MCP server'));
        expect(lines).toEqual(status === 404 ? [] : [`MCP server at ${t.url}/api/mcp (API key required)`]);
      } finally {
        log.mockRestore();
        await t.close();
      }
    }, 60_000);
  }
});
