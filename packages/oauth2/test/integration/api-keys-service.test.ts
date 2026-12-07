import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import { coreMigrator } from '@opencloudcms/db';
import { ApiKeyService } from '../../src/api-keys/api-key.service';
import { generateApiKey, parseApiKey } from '../../src/api-keys/token';
import { AuditService } from '../../src/audit/audit.service';
import type { AuthTables } from '../../src/db/types';
import { PERMISSIONS } from '../../src/permissions';
import { PasswordService } from '../../src/security/password';
import { UserService } from '../../src/users/user.service';
import { startTestDb, type TestDb } from '../support/db';

const DAY = 86_400_000;

describe('ApiKeyService', () => {
  let ctx: TestDb;
  let db: Kysely<AuthTables>;
  let keys: ApiKeyService;
  let users: UserService;
  let n = 0;
  const mk = () => users.create({ email: `k${++n}@x.com`, name: 'K', password: 'correct horse battery' });
  const events = (type: string) => db.selectFrom('auth_audit_events').selectAll().where('type', '=', type).execute();

  beforeAll(async () => {
    ctx = await startTestDb();
    db = ctx.db;
    const audit = new AuditService(db);
    keys = new ApiKeyService(db, audit);
    users = new UserService(db, new PasswordService({ minLength: 12 }), audit, { revokeAllGrants: async () => {}, destroyProviderSessions: async () => {} }, keys);
  }, 60_000);
  afterAll(() => ctx?.stop());

  it('create returns the token once and stores only a hash; default expiry 90 days', async () => {
    const u = await mk();
    const k = await keys.create(u.id, { name: 'ci' }, [...PERMISSIONS], { ip: '1.2.3.4' });
    expect(k.token).toMatch(/^occ_/);
    expect(k.prefix).toBe(k.token.split('_')[1]);
    expect(Math.abs(k.expiresAt!.getTime() - (Date.now() + 90 * DAY))).toBeLessThan(60_000);
    expect(k.permissions).toBeNull();
    expect(k.allowPublish).toBe(false);
    const row = await db.selectFrom('auth_api_keys').selectAll().where('id', '=', k.id).executeTakeFirstOrThrow();
    expect(row.secret_hash).not.toBe(k.token);
    expect(JSON.stringify(row)).not.toContain(parseApiKey(k.token)!.secret);
    expect(await keys.listForUser(u.id)).toHaveLength(1);
    expect((await keys.listAll()).find((x) => x.id === k.id)?.userEmail).toBe(u.email);
    expect((await events('api_key.created')).some((e) => e.user_id === u.id)).toBe(true);
  });

  it('expiresInDays null means no expiry', async () => {
    const u = await mk();
    expect((await keys.create(u.id, { name: 'x', expiresInDays: null }, [...PERMISSIONS])).expiresAt).toBeNull();
  });

  it('rejects permissions beyond the user (422)', async () => {
    const u = await mk();
    await expect(keys.create(u.id, { name: 'x', permissions: ['content.read', 'settings.users'] }, ['content.read'])).rejects.toMatchObject({
      code: 'validation_failed',
      status: 422,
    });
    const ok = await keys.create(u.id, { name: 'x', permissions: ['content.read'] }, ['content.read']);
    expect(ok.permissions).toEqual(['content.read']);
  });

  it('verify accepts, then rejects revoked / expired / wrong secret / unknown', async () => {
    const u = await mk();
    const k = await keys.create(u.id, { name: 'v' }, [...PERMISSIONS]);
    expect((await keys.verify(k.token))?.key.id).toBe(k.id);
    expect(await keys.verify('garbage')).toBeNull();
    const other = parseApiKey(generateApiKey().token)!.secret;
    const wrong = `occ_${k.prefix}_${other}`;
    expect(parseApiKey(wrong)).not.toBeNull(); // well-formed, so verify() reaches the hash comparison
    expect(await keys.verify(wrong)).toBeNull();
    expect(await keys.verify(generateApiKey().token)).toBeNull();

    const e = await keys.create(u.id, { name: 'e' }, [...PERMISSIONS]);
    await db.updateTable('auth_api_keys').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', e.id).execute();
    expect(await keys.verify(e.token)).toBeNull();

    await keys.revoke(k.id, { actorId: u.id, ownerId: u.id });
    expect(await keys.verify(k.token)).toBeNull();
    expect((await events('api_key.revoked')).some((x) => x.actor_id === u.id)).toBe(true);
  });

  it('touches last_used_at only when older than 60 s', async () => {
    const u = await mk();
    const k = await keys.create(u.id, { name: 't' }, [...PERMISSIONS]);
    const used = async () => (await db.selectFrom('auth_api_keys').select('last_used_at').where('id', '=', k.id).executeTakeFirstOrThrow()).last_used_at;
    expect(await used()).toBeNull();
    await keys.verify(k.token);
    const first = await used();
    expect(first).not.toBeNull();
    await keys.verify(k.token);
    expect((await used())!.getTime()).toBe(first!.getTime());
    await db.updateTable('auth_api_keys').set({ last_used_at: new Date(Date.now() - 120_000) }).where('id', '=', k.id).execute();
    await keys.verify(k.token);
    expect(Date.now() - (await used())!.getTime()).toBeLessThan(10_000);
  });

  it('revoke is scoped to the owner (404) and 404 when unknown', async () => {
    const a = await mk();
    const b = await mk();
    const k = await keys.create(a.id, { name: 'o' }, [...PERMISSIONS]);
    await expect(keys.revoke(k.id, { actorId: b.id, ownerId: b.id })).rejects.toMatchObject({ code: 'not_found', status: 404 });
    expect(await keys.verify(k.token)).not.toBeNull();
    await expect(keys.revoke('00000000-0000-0000-0000-000000000000', { actorId: b.id })).rejects.toMatchObject({ status: 404 });
    await keys.revoke(k.id, { actorId: b.id });
    expect(await keys.verify(k.token)).toBeNull();
  });

  it('disabling the user revokes their keys; delete cascades', async () => {
    const admin = await mk();
    const u = await mk();
    const k = await keys.create(u.id, { name: 'd' }, [...PERMISSIONS]);
    await users.setStatus(u.id, 'disabled', { id: admin.id, isSuperAdmin: true, permissions: [...PERMISSIONS] });
    expect(await keys.verify(k.token)).toBeNull();
    expect((await keys.listForUser(u.id))[0].revokedAt).not.toBeNull();

    const v = await mk();
    await keys.create(v.id, { name: 'c' }, [...PERMISSIONS]);
    await users.delete(v.id, { id: admin.id, isSuperAdmin: true, permissions: [...PERMISSIONS] });
    expect(await keys.listForUser(v.id)).toEqual([]);
  });

  it('migration down drops auth_api_keys, up recreates it', async () => {
    const exists = async () =>
      (await sql<{ t: string }>`select table_name as t from information_schema.tables where table_name = 'auth_api_keys'`.execute(db)).rows.length === 1;
    expect(await exists()).toBe(true);
    const m = coreMigrator(db);
    const down = await m.migrateDown();
    expect(down.error).toBeUndefined();
    expect(down.results?.[0]?.migrationName).toBe('oauth2_0005_api_keys');
    expect(await exists()).toBe(false);
    expect((await m.migrateToLatest()).error).toBeUndefined();
    expect(await exists()).toBe(true);
  });
});
