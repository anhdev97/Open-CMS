import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Json<T = unknown> = ColumnType<T, string | T, string | T>;

export interface AuthUsersTable {
  id: Generated<string>;
  email: string;
  name: string;
  password_hash: string | null;
  status: Generated<string>; // 'active' | 'disabled'
  last_login_at: NullableTimestamp;
  locale: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AuthGroupsTable {
  id: Generated<string>;
  /** Slug `^[a-z][a-z0-9-]{0,63}$`; `super-admin` is the built-in system group. */
  key: string;
  name: string;
  /** Permissions (spec B §3.1), stored sorted; ignored for `system` groups (they have all). */
  roles: Generated<string[]>;
  system: Generated<boolean>;
  updated_at: NullableTimestamp;
}

export interface AuthUserGroupsTable {
  user_id: string;
  group_id: string;
}

export interface AuthUserIdentitiesTable {
  id: Generated<string>;
  user_id: string;
  provider: string;
  subject: string;
  email: string | null;
  created_at: Timestamp;
}

export interface AuthOauthClientsTable {
  client_id: string;
  metadata: Json<Record<string, unknown>>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AuthOidcPayloadsTable {
  kind: string;
  id: string;
  payload: Json<Record<string, unknown>>;
  grant_id: string | null;
  uid: string | null;
  user_code: string | null;
  expires_at: NullableTimestamp;
  consumed_at: NullableTimestamp;
}

export interface AuthSessionsTable {
  id_hash: string;
  user_id: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  id_token_enc: string | null;
  access_expires_at: NullableTimestamp;
  idle_expires_at: Date | string;
  absolute_expires_at: Date | string;
  created_at: Timestamp;
  last_seen_at: Timestamp;
  ip: string | null;
  user_agent: string | null;
  refresh_lease_until: NullableTimestamp;
}

export interface AuthSigningKeysTable {
  kid: string;
  jwk_private_enc: string;
  alg: string;
  created_at: Timestamp;
  retired_at: NullableTimestamp;
}

export interface AuthAuditEventsTable {
  id: Generated<string>;
  at: Timestamp;
  type: string;
  user_id: string | null;
  actor_id: string | null;
  ip: string | null;
  user_agent: string | null;
  customer_id: string | null;
  meta: ColumnType<Record<string, unknown>, string | Record<string, unknown> | undefined, string | Record<string, unknown>>;
}

export interface AuthCustomersTable {
  id: Generated<string>;
  name: string | null;
  password_hash: string | null;
  status: Generated<string>; // 'active' | 'disabled'
  last_login_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AuthCustomerIdentifiersTable {
  id: Generated<string>;
  customer_id: string;
  kind: 'email' | 'phone';
  /** Normalized (lower-cased email / E.164 phone). */
  value: string;
  verified_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface AuthCustomerOtpsTable {
  id: Generated<string>;
  purpose: 'login' | 'reset' | 'verify';
  kind: 'email' | 'phone';
  value: string;
  code_hash: string;
  attempts: Generated<number>;
  expires_at: Date | string;
  consumed_at: NullableTimestamp;
  created_at: Timestamp;
  ip: string | null;
}

export interface AuthCustomerSessionsTable {
  id_hash: string;
  customer_id: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  id_token_enc: string | null;
  access_expires_at: NullableTimestamp;
  idle_expires_at: Date | string;
  absolute_expires_at: Date | string;
  created_at: Timestamp;
  last_seen_at: Timestamp;
  ip: string | null;
  user_agent: string | null;
  refresh_lease_until: NullableTimestamp;
}

export interface CustomerKindMethods {
  enabled: boolean;
  otp: boolean;
  password: boolean;
}

export interface CustomerMethods {
  email: CustomerKindMethods;
  phone: CustomerKindMethods;
}

export interface AuthCustomerSettingsTable {
  /** Always 1. */
  id: number;
  methods: Json<CustomerMethods>;
  updated_at: Timestamp;
  updated_by: string | null;
}

export interface AuthCorsOriginsTable {
  id: Generated<string>;
  /** Normalized: lower-case, no trailing slash. */
  origin: string;
  label: Generated<string>;
  allow_content: Generated<boolean>;
  allow_customer: Generated<boolean>;
  redirect_uris: Generated<string[]>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AuthApiKeysTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  prefix: string;
  secret_hash: string;
  permissions: string[] | null;
  allow_publish: Generated<boolean>;
  allow_delete: Generated<boolean>;
  expires_at: NullableTimestamp;
  last_used_at: NullableTimestamp;
  created_at: Generated<Date>;
  revoked_at: NullableTimestamp;
}

export interface AuthTables {
  auth_users: AuthUsersTable;
  auth_groups: AuthGroupsTable;
  auth_user_groups: AuthUserGroupsTable;
  auth_user_identities: AuthUserIdentitiesTable;
  auth_oauth_clients: AuthOauthClientsTable;
  auth_oidc_payloads: AuthOidcPayloadsTable;
  auth_sessions: AuthSessionsTable;
  auth_signing_keys: AuthSigningKeysTable;
  auth_audit_events: AuthAuditEventsTable;
  auth_customers: AuthCustomersTable;
  auth_customer_identifiers: AuthCustomerIdentifiersTable;
  auth_customer_otps: AuthCustomerOtpsTable;
  auth_customer_sessions: AuthCustomerSessionsTable;
  auth_customer_settings: AuthCustomerSettingsTable;
  auth_cors_origins: AuthCorsOriginsTable;
  auth_api_keys: AuthApiKeysTable;
}
