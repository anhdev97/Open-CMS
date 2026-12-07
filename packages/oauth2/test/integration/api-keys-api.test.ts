import 'reflect-metadata';
import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiKeyService } from '../../src/api-keys/api-key.service';
import { ApiKeyAuth, CurrentApiKey, type RequestApiKey } from '../../src/guard/api-key-auth.decorator';
import { CurrentUser, RequirePermission, type RequestUser } from '../../src/guard/current-user.decorator';
import { UserService } from '../../src/users/user.service';
import { createTestApp, type TestApp } from '../support/app';
import { loginAs } from '../support/login';

const PW = 'correct horse battery';

@ApiKeyAuth()
@Controller('api/mcp-probe')
class McpProbeController {
  @Get()
  probe(@CurrentUser() user: RequestUser, @CurrentApiKey() apiKey: RequestApiKey): { user: RequestUser; apiKey: RequestApiKey } {
    return { user, apiKey };
  }

  @Post('update')
  @HttpCode(200)
  @RequirePermission('content.update')
  update(): { ok: true } {
    return { ok: true };
  }
}

describe('API keys: authentication and management routes', () => {
  let t: TestApp;
  let admin: string;
  let contenter: string;
  let adminId: string;
  let contenterId: string;
  let keys: ApiKeyService;

  type Opts = { cookie?: string; token?: string; method?: string; body?: unknown; origin?: string | null };
  const api = async (path: string, o: Opts = {}) => {
    const method = o.method ?? 'GET';
    const headers: Record<string, string> = {};
    if (o.cookie) headers.cookie = `oc_session=${o.cookie}`;
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.origin !== undefined) {
      if (o.origin !== null) headers.origin = o.origin;
    } else if (method !== 'GET') headers.origin = new URL(t.url).origin;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${t.url}${path}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined, redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
  };
  /** Over HTTP (the create route is rate limited per user, so most keys are made through the service). */
  const createKeyHttp = async (cookie: string, body: Record<string, unknown>) => {
    const r = await api('/api/auth/api-keys', { cookie, method: 'POST', body });
    expect(r.status).toBe(201);
    return r.body as { id: string; token: string; permissions: string[] | null };
  };
  const createKey = async (userId: string, input: Parameters<ApiKeyService['create']>[1]) => {
    const u = await t.app.get(UserService).findById(userId);
    return keys.create(userId, input, u!.permissions);
  };

  beforeAll(async () => {
    t = await createTestApp({}, { controllers: [McpProbeController], auth: { rateLimit: { loginPerIp: { limit: 1000 }, loginPerEmail: { limit: 1000 } } } });
    const users = t.app.get(UserService);
    adminId = (await users.create({ email: 'admin@x.com', name: 'Admin', password: PW })).id;
    const gid = (await t.db.selectFrom('auth_groups').select('id').where('key', '=', 'contenter').executeTakeFirstOrThrow()).id;
    contenterId = (await users.create({ email: 'content@x.com', name: 'C', password: PW, groupIds: [gid] })).id;
    admin = (await loginAs(t, 'admin@x.com', PW)).sessionCookie!;
    contenter = (await loginAs(t, 'content@x.com', PW)).sessionCookie!;
    keys = t.app.get(ApiKeyService);
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  it('a created key authenticates the @ApiKeyAuth() probe with narrowed permissions', async () => {
    const k = await createKeyHttp(contenter, { name: 'agent', permissions: ['content.read', 'content.update'] });
    const r = await api('/api/mcp-probe', { token: k.token });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ id: contenterId, email: 'content@x.com', permissions: ['content.read', 'content.update'], isSuperAdmin: false });
    expect(r.body.apiKey).toEqual({ id: k.id, allowPublish: false, allowDelete: false });
  });

  it('a key with permissions null gets all of the user\'s permissions; allow flags are passed through', async () => {
    const k = await createKey(contenterId, { name: 'all', allowPublish: true, allowDelete: true });
    const r = await api('/api/mcp-probe', { token: k.token });
    expect(r.status).toBe(200);
    expect(r.body.user.permissions).toEqual(['content.create', 'content.delete', 'content.read', 'content.submit', 'content.update']);
    expect(r.body.apiKey).toMatchObject({ allowPublish: true, allowDelete: true });
  });

  it('the key never authenticates any other route', async () => {
    const k = await createKey(adminId, { name: 'admin-key' });
    expect((await api('/api/mcp-probe', { token: k.token })).status).toBe(200);
    const customers = await api('/api/admin/customers', { token: k.token });
    expect(customers.status).toBe(401);
    expect(customers.body.error.code).toBe('unauthenticated');
    expect((await api('/api/auth/api-keys', { token: k.token })).status).toBe(401);
    expect((await api('/api/auth/api-keys', { token: k.token, method: 'POST', body: { name: 'x' } })).status).toBe(401);
    expect((await api('/api/admin/api-keys', { token: k.token })).status).toBe(401);
    expect((await api('/api/auth/me', { token: k.token })).status).toBe(401);
  });

  it('an admin session without Authorization does not satisfy the probe', async () => {
    const r = await api('/api/mcp-probe', { cookie: admin });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthenticated');
  });

  it('bad tokens: same 401 body for garbage, unknown prefix, wrong scheme', async () => {
    const k = await createKey(contenterId, { name: 'shape' });
    const bodies = await Promise.all(
      ['garbage', 'occ_aaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', `${k.token}x`].map((tok) => api('/api/mcp-probe', { token: tok })),
    );
    for (const b of bodies) {
      expect(b.status).toBe(401);
      expect(b.body).toEqual({ error: { code: 'unauthenticated', message: 'Authentication required' } });
    }
    const basic = await fetch(`${t.url}/api/mcp-probe`, { headers: { authorization: `Basic ${k.token}` } });
    expect(basic.status).toBe(401);
  });

  it('@RequirePermission is checked against the key\'s narrowed permissions', async () => {
    const ro = await createKey(contenterId, { name: 'ro', permissions: ['content.read'] });
    const denied = await api('/api/mcp-probe/update', { token: ro.token, method: 'POST', origin: null });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('forbidden');
    const rw = await createKey(contenterId, { name: 'rw', permissions: ['content.update'] });
    expect((await api('/api/mcp-probe/update', { token: rw.token, method: 'POST', origin: null })).status).toBe(200);
  });

  it('Origin: absent is fine, foreign is 403 origin_mismatch, the public URL is fine', async () => {
    const k = await createKey(contenterId, { name: 'origin' });
    expect((await api('/api/mcp-probe', { token: k.token })).status).toBe(200);
    const evil = await api('/api/mcp-probe', { token: k.token, origin: 'https://evil.test' });
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('origin_mismatch');
    expect((await api('/api/mcp-probe/update', { token: k.token, method: 'POST', origin: 'https://evil.test' })).status).toBe(403);
    expect((await api('/api/mcp-probe', { token: k.token, origin: new URL(t.url).origin })).status).toBe(200);
  });

  it('a revoked key and a disabled user → 401', async () => {
    const k = await createKeyHttp(contenter, { name: 'to-revoke' });
    const del = await api(`/api/auth/api-keys/${k.id}`, { cookie: contenter, method: 'DELETE' });
    expect(del.status).toBe(204);
    expect((await api('/api/mcp-probe', { token: k.token })).status).toBe(401);

    const users = t.app.get(UserService);
    const uid = (await users.create({ email: 'temp@x.com', name: 'T', password: PW })).id;
    const { token } = await keys.create(uid, { name: 'temp' }, ['content.read']);
    expect((await api('/api/mcp-probe', { token })).status).toBe(200);
    // Disabled directly (no revocation cascade): the authenticator itself must refuse the user.
    await t.db.updateTable('auth_users').set({ status: 'disabled' }).where('id', '=', uid).execute();
    const r = await api('/api/mcp-probe', { token });
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: { code: 'unauthenticated', message: 'Authentication required' } });
  });

  it('an expired key → 401', async () => {
    const k = await createKey(contenterId, { name: 'exp', expiresInDays: 7 });
    await t.db.updateTable('auth_api_keys').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', k.id).execute();
    expect((await api('/api/mcp-probe', { token: k.token })).status).toBe(401);
  });

  it('own keys: POST returns the token once, GET never exposes token or hash; DELETE someone else\'s → 404', async () => {
    const users = t.app.get(UserService);
    const uid = (await users.create({ email: 'own@x.com', name: 'Own', password: PW })).id;
    const own = (await loginAs(t, 'own@x.com', PW)).sessionCookie!;
    const created = await api('/api/auth/api-keys', { cookie: own, method: 'POST', body: { name: '  mine  ', expiresInDays: null } });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('no-store');
    expect(created.body).toMatchObject({ name: 'mine', permissions: null, allowPublish: false, allowDelete: false, expiresAt: null, revokedAt: null });
    expect(created.body.token).toMatch(/^occ_/);
    expect(created.body).not.toHaveProperty('secretHash');
    expect(created.body).not.toHaveProperty('userId');

    const list = await api('/api/auth/api-keys', { cookie: own });
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect(list.body.data.map((k: any) => k.id)).toEqual([created.body.id]);
    expect(Object.keys(list.body.data[0]).sort()).toEqual(
      ['allowDelete', 'allowPublish', 'createdAt', 'expiresAt', 'id', 'lastUsedAt', 'name', 'permissions', 'prefix', 'revokedAt'].sort(),
    );
    const raw = JSON.stringify(list.body);
    expect(raw).not.toMatch(/token|secret|hash/i);
    expect(raw).not.toContain(created.body.token.split('_')[2]);

    // Another user's key is not theirs to revoke.
    const other = await createKey(contenterId, { name: 'not-yours' });
    expect((await api(`/api/auth/api-keys/${other.id}`, { cookie: own, method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/mcp-probe', { token: other.token })).status).toBe(200);
    expect(uid).toBeTruthy();
  });

  it('create validation: name, expiry, permissions (unknown or beyond own) → 422', async () => {
    const bad = [
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(101) },
      { name: 'ok', expiresInDays: 14 },
      { name: 'ok', permissions: ['nope.perm'] },
      { name: 'ok', permissions: ['settings.users'] },
      { name: 'ok', allowPublish: 'yes' },
      { name: 'ok', extra: 1 },
    ];
    for (const body of bad) {
      const r = await api('/api/auth/api-keys', { cookie: contenter, method: 'POST', body });
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.body.error.code).toBe('validation_failed');
    }
  });

  it('writes need the same Origin; non-UUID ids → 404', async () => {
    const r = await api('/api/auth/api-keys', { cookie: contenter, method: 'POST', body: { name: 'x' }, origin: 'https://evil.test' });
    expect(r.status).toBe(403);
    expect((await api('/api/auth/api-keys/not-a-uuid', { cookie: contenter, method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/admin/api-keys/not-a-uuid', { cookie: admin, method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/admin/users/not-a-uuid/api-keys', { cookie: admin, method: 'DELETE' })).status).toBe(404);
  });

  it('create is rate limited to 10/hour per user → 429 with Retry-After', async () => {
    const users = t.app.get(UserService);
    await users.create({ email: 'rl@x.com', name: 'RL', password: PW });
    const rl = (await loginAs(t, 'rl@x.com', PW)).sessionCookie!;
    for (let i = 0; i < 10; i++) await createKeyHttp(rl, { name: `k${i}` });
    const r = await api('/api/auth/api-keys', { cookie: rl, method: 'POST', body: { name: 'k10' } });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('rate_limited');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('admin routes: settings.users required; list shows everyone; revoke one and revoke all', async () => {
    const forbidden = await api('/api/admin/api-keys', { cookie: contenter });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('forbidden');
    expect((await api('/api/admin/users/' + adminId + '/api-keys', { cookie: contenter, method: 'DELETE' })).status).toBe(403);

    const a = await createKey(adminId, { name: 'admin-listed' });
    const c1 = await createKey(contenterId, { name: 'c-listed-1' });
    const c2 = await createKey(contenterId, { name: 'c-listed-2' });
    const list = await api('/api/admin/api-keys', { cookie: admin });
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    const byId = new Map(list.body.data.map((k: any) => [k.id, k]));
    expect(byId.get(a.id)).toMatchObject({ userId: adminId, userEmail: 'admin@x.com' });
    expect(byId.get(c1.id)).toMatchObject({ userId: contenterId, userEmail: 'content@x.com' });
    expect(JSON.stringify(list.body)).not.toMatch(/token|secret|hash/i);

    const revokeOne = await api(`/api/admin/api-keys/${a.id}`, { cookie: admin, method: 'DELETE' });
    expect(revokeOne.status).toBe(204);
    expect((await api('/api/mcp-probe', { token: a.token })).status).toBe(401);
    expect((await api('/api/admin/api-keys/00000000-0000-4000-8000-000000000000', { cookie: admin, method: 'DELETE' })).status).toBe(404);

    const live = (await keys.listForUser(contenterId)).filter((k) => !k.revokedAt).length;
    const all = await api(`/api/admin/users/${contenterId}/api-keys`, { cookie: admin, method: 'DELETE' });
    expect(all.status).toBe(200);
    expect(all.headers.get('cache-control')).toBe('no-store');
    expect(all.body).toEqual({ revoked: live });
    expect(live).toBeGreaterThanOrEqual(2);
    expect((await api('/api/mcp-probe', { token: c1.token })).status).toBe(401);
    expect((await api('/api/mcp-probe', { token: c2.token })).status).toBe(401);
    expect((await api(`/api/admin/users/${contenterId}/api-keys`, { cookie: admin, method: 'DELETE' })).body).toEqual({ revoked: 0 });
  });

  it('a non-super-admin with settings.users cannot revoke a super admin\'s keys (403), but can revoke others', async () => {
    const gid = (await t.db.insertInto('auth_groups').values({ key: 'key-managers', name: 'key-managers', roles: ['settings.users'] }).returning('id').executeTakeFirstOrThrow()).id;
    await t.app.get(UserService).create({ email: 'manager@x.com', name: 'M', password: PW, groupIds: [gid] });
    const manager = (await loginAs(t, 'manager@x.com', PW)).sessionCookie!;

    const sa = await createKey(adminId, { name: 'super-admin-key' });
    const one = await api(`/api/admin/api-keys/${sa.id}`, { cookie: manager, method: 'DELETE' });
    expect(one.status).toBe(403);
    expect(one.body.error.code).toBe('forbidden');
    const all = await api(`/api/admin/users/${adminId}/api-keys`, { cookie: manager, method: 'DELETE' });
    expect(all.status).toBe(403);
    expect(all.body.error.code).toBe('forbidden');
    expect((await api('/api/mcp-probe', { token: sa.token })).status).toBe(200);

    const c = await createKey(contenterId, { name: 'managed' });
    expect((await api(`/api/admin/api-keys/${c.id}`, { cookie: manager, method: 'DELETE' })).status).toBe(204);
    const c2 = await createKey(contenterId, { name: 'managed-2' });
    expect((await api(`/api/admin/users/${contenterId}/api-keys`, { cookie: manager, method: 'DELETE' })).body).toEqual({ revoked: 1 });
    expect((await api('/api/mcp-probe', { token: c2.token })).status).toBe(401);
    expect((await api('/api/admin/users/00000000-0000-4000-8000-000000000000/api-keys', { cookie: manager, method: 'DELETE' })).status).toBe(404);

    // the super admin still can
    expect((await api(`/api/admin/api-keys/${sa.id}`, { cookie: admin, method: 'DELETE' })).status).toBe(204);
  });
});
