import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotFoundException } from '@nestjs/common';
import type { AuditEvent, AuditService, RequestUser } from '@opencloudcms/oauth2';
import type { Permission } from '@opencloudcms/schema';
import { AgentToolError, AgentToolRegistry, readGuide, type AgentContext, type AgentTool } from '../../src/agent';
import type { ResolvedOpenCloudCmsOptions } from '../../src/options';

function user(permissions: Permission[]): RequestUser {
  return { id: '00000000-0000-4000-8000-000000000001', email: 'a@x.io', name: 'A', locale: null, groups: [], permissions, isSuperAdmin: false };
}

function setup(schemaEditable = true, auditFails = false) {
  const events: AuditEvent[] = [];
  const audit = {
    record: async (e: AuditEvent) => {
      if (auditFails) throw new Error('audit db down');
      events.push(e);
    },
  } as unknown as AuditService;
  const registry = new AgentToolRegistry({ schemaEditable } as ResolvedOpenCloudCmsOptions, audit);
  const tools: AgentTool<any>[] = [
    { name: 'read_thing', description: 'r', input: z.object({}), permissions: ['content.read'], write: false, run: async () => ({ ok: true }) },
    {
      name: 'update_thing',
      description: 'u',
      input: z.object({ apiId: z.string(), body: z.object({ title: z.string() }) }),
      permissions: ['content.update'],
      write: true,
      run: async (i: { apiId: string }) => ({ documentId: 'doc_1', apiId: i.apiId }),
    },
    { name: 'publish_thing', description: 'p', input: z.object({}), permissions: ['content.read'], requires: { allowPublish: true }, write: true, run: async () => null },
    { name: 'delete_thing', description: 'd', input: z.object({}), permissions: ['content.read'], requires: { allowDelete: true }, write: true, run: async () => null },
    { name: 'schema_thing', description: 's', input: z.object({}), permissions: ['content.read'], requires: { schemaEditable: true }, write: false, run: async () => null },
    {
      name: 'missing_thing',
      description: 'm',
      input: z.object({}),
      permissions: ['content.read'],
      write: false,
      run: async () => {
        throw new NotFoundException('Unknown thing');
      },
    },
    {
      name: 'broken_thing',
      description: 'b',
      input: z.object({}),
      permissions: ['content.read'],
      write: false,
      run: async () => {
        throw new TypeError('secret detail: cannot read x of undefined');
      },
    },
  ];
  registry.register(...tools);
  return { registry, events };
}

const ctx = (permissions: Permission[], apiKey?: AgentContext['apiKey']): AgentContext => ({ user: user(permissions), apiKey, requestId: 'req-1' });
const names = (ts: AgentTool<any>[]) => ts.map((t) => t.name);

describe('AgentToolRegistry', () => {
  it('hides a tool whose permission the user lacks', () => {
    const { registry } = setup();
    expect(names(registry.available(ctx(['content.read'])))).not.toContain('update_thing');
    expect(names(registry.available(ctx(['content.read', 'content.update'])))).toContain('update_thing');
  });

  it('hides allowPublish / allowDelete tools unless the key allows them', () => {
    const { registry } = setup();
    const off = names(registry.available(ctx(['content.read'], { id: 'k1', allowPublish: false, allowDelete: false })));
    expect(off).not.toContain('publish_thing');
    expect(off).not.toContain('delete_thing');
    expect(names(registry.available(ctx(['content.read'])))).not.toContain('publish_thing');
    const on = names(registry.available(ctx(['content.read'], { id: 'k1', allowPublish: true, allowDelete: true })));
    expect(on).toContain('publish_thing');
    expect(on).toContain('delete_thing');
  });

  it('hides schemaEditable tools when schema editing is off', () => {
    expect(names(setup(false).registry.available(ctx(['content.read'])))).not.toContain('schema_thing');
    expect(names(setup(true).registry.available(ctx(['content.read'])))).toContain('schema_thing');
  });

  it('refuses a hidden or unknown tool with forbidden', async () => {
    const { registry } = setup();
    await expect(registry.call('update_thing', { apiId: 'x', body: { title: 't' } }, ctx(['content.read']))).rejects.toMatchObject({ code: 'forbidden' });
    await expect(registry.call('nope', {}, ctx(['content.read']))).rejects.toBeInstanceOf(AgentToolError);
    await expect(registry.call('nope', {}, ctx(['content.read']))).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('rejects bad input with validation_failed and issue paths', async () => {
    const { registry } = setup();
    const err = await registry.call('update_thing', { apiId: 'x', body: { title: 3 } }, ctx(['content.update'])).catch((e) => e);
    expect(err).toBeInstanceOf(AgentToolError);
    expect(err.code).toBe('validation_failed');
    expect(err.issues).toEqual([expect.objectContaining({ path: ['body', 'title'], message: expect.any(String) })]);
  });

  it('maps HttpException to a tool error (404 → not_found)', async () => {
    const { registry } = setup();
    await expect(registry.call('missing_thing', {}, ctx(['content.read']))).rejects.toMatchObject({ code: 'not_found', message: 'Unknown thing' });
  });

  it('audits a write once with apiKeyId and targets, never the input payload', async () => {
    const { registry, events } = setup();
    const r = await registry.call('update_thing', { apiId: 'product', body: { title: 'Secret title' } }, ctx(['content.update'], { id: 'key_1', allowPublish: false, allowDelete: false }));
    expect(r).toEqual({ documentId: 'doc_1', apiId: 'product' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'agent.tool_call', actorId: user([]).id, meta: { tool: 'update_thing', apiKeyId: 'key_1' } });
    expect((events[0].meta!.targets as string[]).sort()).toEqual(['doc_1', 'product']);
    expect(JSON.stringify(events[0])).not.toContain('Secret title');
  });

  it('turns an unexpected error into internal_error without its message', async () => {
    const { registry } = setup();
    const err = await registry.call('broken_thing', {}, ctx(['content.read'])).catch((e) => e);
    expect(err).toBeInstanceOf(AgentToolError);
    expect(err).toMatchObject({ code: 'internal_error', message: 'Internal error' });
    expect(err.message).not.toContain('secret detail');
  });

  it('returns the result of a committed write when the audit insert fails', async () => {
    const { registry } = setup(true, true);
    await expect(registry.call('update_thing', { apiId: 'p', body: { title: 't' } }, ctx(['content.update']))).resolves.toEqual({ documentId: 'doc_1', apiId: 'p' });
  });

  it('does not audit reads', async () => {
    const { registry, events } = setup();
    await registry.call('read_thing', {}, ctx(['content.read']));
    expect(events).toHaveLength(0);
  });

  it('readGuide returns the bundled markdown', () => {
    const g = readGuide();
    expect(g).toContain('plan_content_type_change');
    expect(g).toContain('migrations/');
  });
});
