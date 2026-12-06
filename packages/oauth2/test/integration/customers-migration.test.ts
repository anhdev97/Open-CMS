import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import { coreMigrator } from '@opencloudcms/db';
import { startTestDb, type TestDb } from '../support/db';

const NEW = ['auth_customers', 'auth_customer_identifiers', 'auth_customer_otps', 'auth_customer_sessions', 'auth_customer_settings', 'auth_cors_origins'];
const tables = async (db: Kysely<any>): Promise<string[]> =>
  (await sql<{ t: string }>`select table_name as t from information_schema.tables where table_schema = 'public' and table_name like 'auth\\_%' order by 1`.execute(db)).rows.map((r) => r.t);
const cols = async (db: Kysely<any>, t: string) =>
  (await sql<any>`select column_name, data_type, is_nullable from information_schema.columns where table_name = ${t} order by column_name`.execute(db)).rows;

describe('oauth2_0004_customers', () => {
  let ctx: TestDb;
  let db: Kysely<any>;
  beforeAll(async () => {
    ctx = await startTestDb();
    db = ctx.db as Kysely<any>;
  }, 60_000);
  afterAll(async () => {
    await ctx?.stop();
  });

  it('up creates the tables and the audit column', async () => {
    const t = await tables(db);
    for (const n of NEW) expect(t).toContain(n);
    expect((await cols(db, 'auth_audit_events')).map((c: any) => c.column_name)).toContain('customer_id');
  });

  it('customer sessions mirror auth_sessions with customer_id', async () => {
    const strip = (rows: any[]) => rows.map((r) => `${r.column_name}:${r.data_type}:${r.is_nullable}`);
    const a = strip(await cols(db, 'auth_sessions')).map((s) => s.replace(/^user_id:/, 'customer_id:')).sort();
    expect(strip(await cols(db, 'auth_customer_sessions')).sort()).toEqual(a);
  });

  it('unique (kind, value) on identifiers; cascade from customer', async () => {
    const c = await db.insertInto('auth_customers').values({ name: 'C' }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('auth_customer_identifiers').values({ customer_id: c.id, kind: 'email', value: 'a@b.com' }).execute();
    await expect(
      db.insertInto('auth_customer_identifiers').values({ customer_id: c.id, kind: 'email', value: 'a@b.com' }).execute(),
    ).rejects.toThrow();
    await db.deleteFrom('auth_customers').where('id', '=', c.id).execute();
    expect(await db.selectFrom('auth_customer_identifiers').selectAll().execute()).toEqual([]);
  });

  it('checks on otp purpose/kind', async () => {
    const row = (purpose: string, kind: string) => ({
      purpose, kind, value: 'x', code_hash: 'h', expires_at: new Date(Date.now() + 1000),
    });
    for (const p of ['login', 'reset', 'verify']) await db.insertInto('auth_customer_otps').values(row(p, 'email') as any).execute();
    await expect(db.insertInto('auth_customer_otps').values(row('bogus', 'email') as any).execute()).rejects.toThrow();
    await expect(db.insertInto('auth_customer_otps').values(row('login', 'fax') as any).execute()).rejects.toThrow();
  });

  it('settings is a single row id = 1', async () => {
    await sql`insert into auth_customer_settings (id, methods) values (1, '{}'::jsonb)`.execute(db);
    await expect(sql`insert into auth_customer_settings (id, methods) values (2, '{}'::jsonb)`.execute(db)).rejects.toThrow();
  });

  it('down drops them and the audit column', async () => {
    const { error } = await coreMigrator(db).migrateTo('oauth2_0003_groups');
    if (error) throw error;
    const t = await tables(db);
    for (const n of NEW) expect(t).not.toContain(n);
    expect((await cols(db, 'auth_audit_events')).map((c: any) => c.column_name)).not.toContain('customer_id');
  });
});
