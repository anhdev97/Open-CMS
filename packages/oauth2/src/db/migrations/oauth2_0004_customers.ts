import { sql, type Kysely, type Migration } from 'kysely';

const now = sql`now()`;
const uuid = sql`gen_random_uuid()`;

/** Storefront customers: accounts, identifiers, OTPs, sessions, sign-in settings, CORS origins. */
export const oauth2_0004_customers: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('auth_customers')
      .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(uuid))
      .addColumn('name', 'text')
      .addColumn('password_hash', 'text')
      .addColumn('status', 'text', (c) => c.notNull().defaultTo('active'))
      .addColumn('last_login_at', 'timestamptz')
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addCheckConstraint('auth_customers_status_ck', sql`status in ('active', 'disabled')`)
      .execute();

    await db.schema
      .createTable('auth_customer_identifiers')
      .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(uuid))
      .addColumn('customer_id', 'uuid', (c) => c.notNull().references('auth_customers.id').onDelete('cascade'))
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('value', 'text', (c) => c.notNull())
      .addColumn('verified_at', 'timestamptz')
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addCheckConstraint('auth_customer_identifiers_kind_ck', sql`kind in ('email', 'phone')`)
      .addUniqueConstraint('auth_customer_identifiers_kind_value_uq', ['kind', 'value'])
      .execute();
    await db.schema.createIndex('auth_customer_identifiers_customer_idx').on('auth_customer_identifiers').column('customer_id').execute();

    await db.schema
      .createTable('auth_customer_otps')
      .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(uuid))
      .addColumn('purpose', 'text', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('value', 'text', (c) => c.notNull())
      .addColumn('code_hash', 'text', (c) => c.notNull())
      .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('expires_at', 'timestamptz', (c) => c.notNull())
      .addColumn('consumed_at', 'timestamptz')
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addColumn('ip', 'text')
      .addCheckConstraint('auth_customer_otps_purpose_ck', sql`purpose in ('login', 'reset', 'verify')`)
      .addCheckConstraint('auth_customer_otps_kind_ck', sql`kind in ('email', 'phone')`)
      .execute();
    await db.schema
      .createIndex('auth_customer_otps_lookup_idx')
      .on('auth_customer_otps')
      .columns(['kind', 'value', 'purpose', 'created_at'])
      .execute();
    await db.schema.createIndex('auth_customer_otps_expires_idx').on('auth_customer_otps').column('expires_at').execute();

    await db.schema
      .createTable('auth_customer_sessions')
      .addColumn('id_hash', 'text', (c) => c.primaryKey())
      .addColumn('customer_id', 'uuid', (c) => c.notNull().references('auth_customers.id').onDelete('cascade'))
      .addColumn('access_token_enc', 'text')
      .addColumn('refresh_token_enc', 'text')
      .addColumn('id_token_enc', 'text')
      .addColumn('access_expires_at', 'timestamptz')
      .addColumn('idle_expires_at', 'timestamptz', (c) => c.notNull())
      .addColumn('absolute_expires_at', 'timestamptz', (c) => c.notNull())
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addColumn('last_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addColumn('ip', 'text')
      .addColumn('user_agent', 'text')
      .addColumn('refresh_lease_until', 'timestamptz')
      .execute();
    await db.schema.createIndex('auth_customer_sessions_customer_idx').on('auth_customer_sessions').column('customer_id').execute();
    await db.schema.createIndex('auth_customer_sessions_idle_idx').on('auth_customer_sessions').column('idle_expires_at').execute();
    await db.schema.createIndex('auth_customer_sessions_absolute_idx').on('auth_customer_sessions').column('absolute_expires_at').execute();

    await db.schema
      .createTable('auth_customer_settings')
      .addColumn('id', 'integer', (c) => c.primaryKey())
      .addColumn('methods', 'jsonb', (c) => c.notNull())
      .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addColumn('updated_by', 'uuid')
      .addCheckConstraint('auth_customer_settings_single_ck', sql`id = 1`)
      .execute();

    await db.schema
      .createTable('auth_cors_origins')
      .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(uuid))
      .addColumn('origin', 'text', (c) => c.notNull().unique())
      .addColumn('label', 'text', (c) => c.notNull().defaultTo(''))
      .addColumn('allow_content', 'boolean', (c) => c.notNull().defaultTo(false))
      .addColumn('allow_customer', 'boolean', (c) => c.notNull().defaultTo(false))
      .addColumn('redirect_uris', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(now))
      .execute();

    await sql`alter table auth_audit_events add column customer_id uuid`.execute(db);
  },

  async down(db: Kysely<any>) {
    await sql`alter table auth_audit_events drop column customer_id`.execute(db);
    for (const t of [
      'auth_cors_origins',
      'auth_customer_settings',
      'auth_customer_sessions',
      'auth_customer_otps',
      'auth_customer_identifiers',
      'auth_customers',
    ]) {
      await db.schema.dropTable(t).execute();
    }
  },
};
