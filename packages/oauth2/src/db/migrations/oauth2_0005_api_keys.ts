import { sql, type Kysely, type Migration } from 'kysely';

/** Personal API keys (MCP agent access): only a SHA-256 of the secret is stored. */
export const oauth2_0005_api_keys: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('auth_api_keys')
      .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
      .addColumn('user_id', 'uuid', (c) => c.notNull().references('auth_users.id').onDelete('cascade'))
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('prefix', 'text', (c) => c.notNull())
      .addColumn('secret_hash', 'text', (c) => c.notNull())
      .addColumn('permissions', sql`text[]`)
      .addColumn('allow_publish', 'boolean', (c) => c.notNull().defaultTo(false))
      .addColumn('allow_delete', 'boolean', (c) => c.notNull().defaultTo(false))
      .addColumn('expires_at', 'timestamptz')
      .addColumn('last_used_at', 'timestamptz')
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
      .addColumn('revoked_at', 'timestamptz')
      .addUniqueConstraint('auth_api_keys_prefix_uq', ['prefix'])
      .addCheckConstraint('auth_api_keys_name_ck', sql`char_length(name) between 1 and 100`)
      .execute();
    await db.schema.createIndex('auth_api_keys_user_idx').on('auth_api_keys').column('user_id').execute();
  },

  async down(db: Kysely<any>) {
    await db.schema.dropTable('auth_api_keys').execute();
  },
};
