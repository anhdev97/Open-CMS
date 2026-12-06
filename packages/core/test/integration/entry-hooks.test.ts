import { ConflictException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineContentType, f } from '@opencloudcms/schema';
import { loginAs } from '../../../oauth2/test/support/login';
import { defineHooks, PrivateEntriesService, type HookActor } from '../../src';
import { createCoreTestApp, type CoreTestApp } from '../support/core-app';

const PW = 'correct horse battery';

const noteDef = defineContentType({
  id: 'ct_ehnote',
  apiId: 'note',
  displayName: 'Note',
  private: true,
  fields: { title: f.text({ id: 'fld_ehtitl' }) },
} as any);
const plainDef = defineContentType({ id: 'ct_ehplan', apiId: 'plain', displayName: 'Plain', fields: { title: f.text({ id: 'fld_ehptit' }) } } as any);
const legacyDef = defineContentType({ id: 'ct_ehlega', apiId: 'legacy', displayName: 'Legacy', fields: { title: f.text({ id: 'fld_ehltit' }) } } as any);

interface Seen {
  hook: string;
  actor: HookActor;
  documentId?: string;
  title?: unknown;
  readBack?: unknown;
}
const seen: Seen[] = [];
let failBefore = false;

describe('entry hooks: actor, afterCreate, afterUpdate', () => {
  let t: CoreTestApp;
  let cookie = '';
  let adminId = '';

  const call = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${t.baseUrl}${p}`, {
      ...init,
      headers: { cookie, origin: t.url, 'content-type': 'application/json', ...(init.headers as object) },
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const post = (p: string, body?: unknown) => call(p, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const patch = (p: string, body: unknown) => call(p, { method: 'PATCH', body: JSON.stringify(body) });
  const of = (hook: string) => seen.filter((s) => s.hook === hook);

  beforeAll(async () => {
    t = await createCoreTestApp({
      hooks: [
        defineHooks('note', {
          beforeCreate: (data, ctx) => {
            seen.push({ hook: 'beforeCreate', actor: ctx.actor });
            if (failBefore) throw new Error('refused');
            return data;
          },
          afterCreate: async (entry, ctx) => {
            const row = await ctx.db.selectFrom('ct_note').selectAll().where('document_id', '=', entry.documentId as string).executeTakeFirst();
            seen.push({ hook: 'afterCreate', actor: ctx.actor, documentId: entry.documentId as string, readBack: row?.title });
          },
          afterUpdate: (entry, ctx) => {
            seen.push({ hook: 'afterUpdate', actor: ctx.actor, documentId: ctx.documentId, title: entry.title });
          },
        }),
        defineHooks('plain', {
          afterCreate: (entry, ctx) => {
            seen.push({ hook: 'plain.afterCreate', actor: ctx.actor, documentId: entry.documentId as string });
          },
          afterUpdate: (_entry, ctx) => {
            seen.push({ hook: 'plain.afterUpdate', actor: ctx.actor, documentId: ctx.documentId });
          },
          afterPublish: (_doc, ctx) => {
            seen.push({ hook: 'plain.afterPublish', actor: ctx.actor });
          },
          afterDelete: (_id, ctx) => {
            seen.push({ hook: 'plain.afterDelete', actor: ctx.actor });
          },
        }),
        defineHooks('legacy', { beforeCreate: (data) => ({ ...data, title: `${String(data.title)}!` }) }),
      ],
    });
    const setup = await fetch(`${t.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    cookie = `oc_session=${(await loginAs(t, 'admin@example.com', PW)).sessionCookie}`;
    adminId = (await call('/api/auth/me')).body.id;
    expect(adminId).toBeTruthy();
    for (const def of [noteDef, plainDef, legacyDef]) {
      const r = await post('/api/admin/content-types', { definition: def });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  });
  afterAll(async () => {
    await t.close();
  });

  const service = () => t.app.get(PrivateEntriesService);

  it('afterCreate runs once with the committed entry; the row is readable through ctx.db', async () => {
    seen.length = 0;
    const created = await service().create('note', { title: 'hello' });
    const calls = of('afterCreate');
    expect(calls).toHaveLength(1);
    expect(calls[0].documentId).toBe(created.data.documentId);
    expect(calls[0].readBack).toBe('hello');
  });

  it('afterUpdate receives the updated draft and ctx.documentId', async () => {
    const created = await service().create('note', { title: 'one' });
    seen.length = 0;
    await service().update('note', created.data.documentId as string, { title: 'two' });
    const calls = of('afterUpdate');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ documentId: created.data.documentId, title: 'two' });
  });

  it('admin API create and update: actor is the admin user', async () => {
    seen.length = 0;
    const r = await post('/api/admin/content/plain', { title: 'a' });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const id = r.body.data.documentId;
    expect(of('plain.afterCreate')).toEqual([{ hook: 'plain.afterCreate', actor: { kind: 'admin', id: adminId }, documentId: id }]);
    expect((await patch(`/api/admin/content/plain/${id}`, { title: 'b' })).status).toBeLessThan(300);
    expect(of('plain.afterUpdate')[0].actor).toEqual({ kind: 'admin', id: adminId });
    expect((await post(`/api/admin/content/plain/${id}/publish`)).status).toBe(200);
    expect(of('plain.afterPublish')[0].actor).toEqual({ kind: 'admin', id: adminId });
    expect((await call(`/api/admin/content/plain/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect(of('plain.afterDelete')[0].actor).toEqual({ kind: 'admin', id: adminId });
  });

  it('PrivateEntriesService: customer option, user option, and no option (system)', async () => {
    seen.length = 0;
    const a = await service().create('note', { title: 'c' }, { customer: { id: 'c1' } });
    const b = await service().create('note', { title: 's' });
    await service().update('note', b.data.documentId as string, { title: 'u' }, { user: { id: 'u9', permissions: [] }, customer: { id: 'c2' } });
    await service().update('note', b.data.documentId as string, { title: 'v' }, { user: { id: 'u9', permissions: [] } });
    expect(of('afterCreate').map((s) => s.actor)).toEqual([{ kind: 'customer', id: 'c1' }, { kind: 'system' }]);
    expect(of('beforeCreate').map((s) => s.actor)).toEqual([{ kind: 'customer', id: 'c1' }, { kind: 'system' }]);
    expect(of('afterUpdate').map((s) => s.actor)).toEqual([{ kind: 'customer', id: 'c2' }, { kind: 'admin', id: 'u9' }]);
    expect(a.data.documentId).toBeTruthy();
  });

  it('beforeCreate throwing: afterCreate is not called', async () => {
    seen.length = 0;
    failBefore = true;
    try {
      await expect(service().create('note', { title: 'x' })).rejects.toThrow('refused');
    } finally {
      failBefore = false;
    }
    expect(of('afterCreate')).toHaveLength(0);
  });

  it('a hook without the new members keeps working', async () => {
    const r = await post('/api/admin/content/legacy', { title: 'x' });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(r.body.data.title).toBe('x!');
  });
});

const reviewDef = defineContentType({
  id: 'ct_ehrevw',
  apiId: 'reviewed',
  displayName: 'Reviewed',
  review: true,
  fields: { title: f.text({ id: 'fld_ehrtit' }) },
} as any);

describe('entry hooks: workflow transitions', () => {
  let t: CoreTestApp;
  let cookie = '';
  let adminId = '';
  const log: string[] = [];
  const actors: HookActor[] = [];
  let refuse = false;
  let failAfter = false;
  let lockedState: string | undefined;

  const call = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${t.baseUrl}${p}`, {
      ...init,
      headers: { cookie, origin: t.url, 'content-type': 'application/json', ...(init.headers as object) },
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const post = (p: string, body?: unknown) => call(p, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const wfState = async (id: string) =>
    (await t.db.selectFrom('opencms_workflow' as any).select('state').where('document_id', '=', id).executeTakeFirst()) as { state: string } | undefined;

  beforeAll(async () => {
    t = await createCoreTestApp({
      hooks: [
        defineHooks('reviewed', {
          beforeTransition: async (id, action, ctx) => {
            log.push(`before:${action}`);
            actors.push(ctx.actor);
            const row = await ctx.db.selectFrom('opencms_workflow' as any).select('state').where('document_id', '=', id).executeTakeFirst();
            lockedState = (row as any)?.state;
            if (refuse) throw new ConflictException({ code: 'transition_refused', message: 'no' });
          },
          afterTransition: async (id, action, ctx) => {
            const row = await ctx.db.selectFrom('opencms_workflow' as any).select('state').where('document_id', '=', id).executeTakeFirst();
            log.push(`after:${action}:${(row as any)?.state}`);
            if (failAfter) throw new ConflictException({ code: 'after_failed', message: 'after' });
          },
          beforePublish: () => {
            log.push('beforePublish');
          },
          afterPublish: () => {
            log.push('afterPublish');
          },
        }),
      ],
    });
    const setup = await fetch(`${t.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.url },
      body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: PW }),
    });
    expect(setup.status).toBeLessThan(300);
    cookie = `oc_session=${(await loginAs(t, 'admin@example.com', PW)).sessionCookie}`;
    adminId = (await call('/api/auth/me')).body.id;
    const r = await post('/api/admin/content-types', { definition: reviewDef });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }, 120_000);
  afterAll(async () => {
    await t?.close();
  });

  const mk = async () => (await post('/api/admin/content/reviewed', { title: 't' })).body.data.documentId as string;

  it('submit, withdraw, reject: before runs first, after sees the committed state; actor is the admin', async () => {
    const id = await mk();
    const p = `/api/admin/content/reviewed/${id}`;
    log.length = 0;
    actors.length = 0;
    expect((await post(`${p}/submit`)).status).toBe(200);
    expect(log).toEqual(['before:submit', 'after:submit:in_review']);
    expect((await post(`${p}/withdraw`)).status).toBe(200);
    expect((await post(`${p}/submit`)).status).toBe(200);
    expect((await post(`${p}/reject`, { note: 'nope' })).status).toBe(200);
    expect(log).toEqual([
      'before:submit', 'after:submit:in_review',
      'before:withdraw', 'after:withdraw:draft',
      'before:submit', 'after:submit:in_review',
      'before:reject', 'after:reject:draft',
    ]);
    expect(actors.every((a) => a.kind === 'admin' && a.id === adminId)).toBe(true);
  });

  it('beforeTransition throwing refuses: error status, state unchanged, no after hook', async () => {
    const id = await mk();
    log.length = 0;
    refuse = true;
    try {
      const r = await post(`/api/admin/content/reviewed/${id}/submit`);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('transition_refused');
    } finally {
      refuse = false;
    }
    expect(log).toEqual(['before:submit']);
    expect(await wfState(id)).toBeUndefined();
    expect((await post(`/api/admin/content/reviewed/${id}/submit`)).status).toBe(200);
  });

  it('approve runs the publish hooks, not the transition hooks', async () => {
    const id = await mk();
    const p = `/api/admin/content/reviewed/${id}`;
    expect((await post(`${p}/submit`)).status).toBe(200);
    log.length = 0;
    const r = await post(`${p}/approve`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(log).toEqual(['beforePublish', 'afterPublish']);
  });

  it('a refused transition does not call beforeTransition', async () => {
    const id = await mk();
    const p = `/api/admin/content/reviewed/${id}`;
    expect((await post(`${p}/submit`)).status).toBe(200);
    log.length = 0;
    const twice = await post(`${p}/submit`);
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('invalid_transition');
    expect((await post(`${p}/reject`, { note: '  ' })).status).toBe(422);
    expect((await post(`/api/admin/content/reviewed/00000000-0000-4000-8000-000000000000/submit`)).status).toBe(404);
    expect(log).toEqual([]);
  });

  it('beforeTransition runs in the transition transaction and sees the locked workflow row', async () => {
    const id = await mk();
    const p = `/api/admin/content/reviewed/${id}`;
    lockedState = 'unset';
    expect((await post(`${p}/submit`)).status).toBe(200);
    expect(lockedState).toBe('draft'); // row created and locked, new state not yet written
    lockedState = 'unset';
    expect((await post(`${p}/reject`, { note: 'x' })).status).toBe(200);
    expect(lockedState).toBe('in_review');
  });

  it('afterTransition throwing: the request errors but the new state is committed', async () => {
    const id = await mk();
    failAfter = true;
    try {
      const r = await post(`/api/admin/content/reviewed/${id}/submit`);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('after_failed');
    } finally {
      failAfter = false;
    }
    expect((await wfState(id))?.state).toBe('in_review');
  });
});
