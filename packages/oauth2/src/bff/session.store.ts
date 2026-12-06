import { randomBytes } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { OAuth2Config } from '../config/schema';
import type { AuthSessionsTable, AuthTables } from '../db/types';
import { deriveKey, open, seal, sha256 } from '../security/crypto';
import type { TokenSet } from './oidc-client';

/** A BFF session with its tokens opened. Expiry is NOT checked here (the guard does that). */
export interface SessionRow {
  idHash: string;
  /** The session's owner: `user_id` (admin) or `customer_id` (customer), per the store's `ownerColumn`. */
  userId: string;
  accessToken: string;
  refreshToken?: string;
  idToken: string;
  accessExpiresAt?: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  createdAt: Date;
  lastSeenAt: Date;
  ip?: string;
  userAgent?: string;
}

/** touch() writes at most once per this many ms. */
const TOUCH_INTERVAL_MS = 60_000;
/** How long a claimed refresh lease is valid (R18). */
export const REFRESH_LEASE_SEC = 10;

/** Session lifetimes of one realm: admin reads them from the auth settings, customers from `storefront.ttl`. */
export interface SessionTtlSource {
  getTtls(): Promise<{ sessionIdle: number; sessionAbsolute: number }>;
}

/** Which table a store keeps its sessions in; both tables have the same columns apart from the owner column. */
export type SessionTable =
  | { table: 'auth_sessions'; ownerColumn: 'user_id' }
  | { table: 'auth_customer_sessions'; ownerColumn: 'customer_id' };

export const ADMIN_SESSION_TABLE: SessionTable = { table: 'auth_sessions', ownerColumn: 'user_id' };
export const CUSTOMER_SESSION_TABLE: SessionTable = { table: 'auth_customer_sessions', ownerColumn: 'customer_id' };

/** A row of either session table, the owner column read generically. */
type AnySessionRow = Omit<Selectable<AuthSessionsTable>, 'user_id'>;

/**
 * Server-side store of BFF sessions (`auth_sessions` for admin, spec §4; `auth_customer_sessions` for the
 * site's customers). The browser only holds the cookie value. Registered through factories: the admin store
 * under its class token (and ADMIN_SESSIONS), the customer store under CUSTOMER_SESSIONS.
 */
export class SessionStore {
  private readonly key: Buffer;
  /** Queries name the table at runtime; both tables share their columns, so the builder is typed loosely. */
  private readonly db: Kysely<any>;
  private readonly table: SessionTable['table'];
  private readonly ownerColumn: SessionTable['ownerColumn'];

  constructor(
    db: Kysely<AuthTables>,
    cfg: OAuth2Config,
    private readonly settings: SessionTtlSource,
    where: SessionTable = ADMIN_SESSION_TABLE,
  ) {
    this.db = db as Kysely<any>;
    this.key = deriveKey(cfg.secret, 'token');
    this.table = where.table;
    this.ownerColumn = where.ownerColumn;
  }

  /** `userId` is the owner: an admin user id or a customer id, per the store's table. */
  async create(
    userId: string,
    tokens: TokenSet,
    meta: { ip?: string; userAgent?: string },
  ): Promise<{ cookieValue: string; idHash: string }> {
    const ttl = await this.settings.getTtls();
    const cookieValue = randomBytes(32).toString('base64url');
    const idHash = sha256(cookieValue);
    const now = new Date();
    await this.db
      .insertInto(this.table)
      .values({
        id_hash: idHash,
        [this.ownerColumn]: userId,
        access_token_enc: seal(this.key, tokens.accessToken),
        refresh_token_enc: tokens.refreshToken ? seal(this.key, tokens.refreshToken) : null,
        id_token_enc: tokens.idToken ? seal(this.key, tokens.idToken) : null,
        access_expires_at: accessExpiry(now, tokens),
        idle_expires_at: new Date(now.getTime() + Math.min(ttl.sessionIdle, ttl.sessionAbsolute) * 1000),
        absolute_expires_at: new Date(now.getTime() + ttl.sessionAbsolute * 1000),
        created_at: now,
        last_seen_at: now,
        ip: meta.ip ?? null,
        user_agent: meta.userAgent ?? null,
      })
      .execute();
    return { cookieValue, idHash };
  }

  async get(cookieValue: string): Promise<SessionRow | undefined> {
    if (!cookieValue) return undefined;
    return this.getByHash(sha256(cookieValue));
  }

  /** Same as get(), by `sha256(cookie)`. */
  async getByHash(idHash: string): Promise<SessionRow | undefined> {
    const row = await this.db.selectFrom(this.table).selectAll().where('id_hash', '=', idHash).executeTakeFirst();
    return row ? this.toRow(row) : undefined;
  }

  /**
   * Claims the refresh lease (R18) with one atomic UPDATE: succeeds only when no unexpired lease exists.
   * Returns the (decrypted) row for the winner, undefined when the session is gone or someone else holds
   * the lease. No transaction stays open: the caller does the HTTP refresh afterwards.
   */
  async claimRefresh(idHash: string): Promise<SessionRow | undefined> {
    const row = await this.db
      .updateTable(this.table)
      .set({ refresh_lease_until: sql<Date>`now() + make_interval(secs => ${REFRESH_LEASE_SEC})` })
      .where('id_hash', '=', idHash)
      .where((eb) => eb.or([eb('refresh_lease_until', 'is', null), eb('refresh_lease_until', '<', sql<Date>`now()`)]))
      .returningAll()
      .executeTakeFirst();
    return row ? this.toRow(row) : undefined;
  }

  /**
   * Stores the refreshed tokens and releases the lease. A refresh/id token missing from the response
   * keeps the stored one.
   */
  async completeRefresh(idHash: string, tokens: TokenSet): Promise<void> {
    const now = new Date();
    await this.db
      .updateTable(this.table)
      .set({
        access_token_enc: seal(this.key, tokens.accessToken),
        access_expires_at: accessExpiry(now, tokens),
        ...(tokens.refreshToken ? { refresh_token_enc: seal(this.key, tokens.refreshToken) } : {}),
        ...(tokens.idToken ? { id_token_enc: seal(this.key, tokens.idToken) } : {}),
        refresh_lease_until: null,
      })
      .where('id_hash', '=', idHash)
      .execute();
  }

  /** Releases the lease without changing tokens (refresh failed or turned out unnecessary). */
  async releaseRefresh(idHash: string): Promise<void> {
    await this.db.updateTable(this.table).set({ refresh_lease_until: null }).where('id_hash', '=', idHash).execute();
  }

  /** Slides the idle expiry to min(now + idle, absolute); a no-op if last seen < 60 s before `now`. */
  async touch(idHash: string, now: Date = new Date()): Promise<void> {
    const ttl = await this.settings.getTtls();
    const idle = new Date(now.getTime() + ttl.sessionIdle * 1000);
    await this.db
      .updateTable(this.table)
      .set({
        last_seen_at: now,
        idle_expires_at: sql<Date>`least(${idle}::timestamptz, absolute_expires_at)`,
      })
      .where('id_hash', '=', idHash)
      .where('last_seen_at', '<', new Date(now.getTime() - TOUCH_INTERVAL_MS))
      .execute();
  }

  /**
   * The provider Grant behind a session: its stored refresh token is the id of the adapter's
   * `RefreshToken` row, which carries the grant id. Undefined when the session or token is gone.
   */
  async grantIdOf(idHash: string): Promise<string | undefined> {
    const refreshToken = (await this.getByHash(idHash))?.refreshToken;
    if (!refreshToken) return undefined;
    const row = await this.db
      .selectFrom('auth_oidc_payloads')
      .select('grant_id')
      .where('kind', '=', 'RefreshToken')
      .where('id', '=', refreshToken)
      .executeTakeFirst();
    return row?.grant_id ?? undefined;
  }

  /** Deletes every session of `ownerId` (a user or customer id, per the store's table), except `exceptIdHash`. */
  async deleteByOwner(ownerId: string, exceptIdHash?: string): Promise<void> {
    let q = this.db.deleteFrom(this.table).where(this.ownerColumn, '=', ownerId);
    if (exceptIdHash) q = q.where('id_hash', '<>', exceptIdHash);
    await q.execute();
  }

  async delete(idHash: string): Promise<void> {
    await this.db.deleteFrom(this.table).where('id_hash', '=', idHash).execute();
  }

  private toRow(raw: unknown): SessionRow {
    const r = raw as AnySessionRow;
    const opt = (v: string | null) => (v ? open(this.key, v) : undefined);
    return {
      idHash: r.id_hash,
      userId: (raw as Record<string, string>)[this.ownerColumn]!,
      accessToken: opt(r.access_token_enc) ?? '',
      refreshToken: opt(r.refresh_token_enc),
      idToken: opt(r.id_token_enc) ?? '',
      accessExpiresAt: r.access_expires_at ? new Date(r.access_expires_at as Date) : undefined,
      idleExpiresAt: new Date(r.idle_expires_at),
      absoluteExpiresAt: new Date(r.absolute_expires_at),
      createdAt: new Date(r.created_at as Date),
      lastSeenAt: new Date(r.last_seen_at as Date),
      ip: r.ip ?? undefined,
      userAgent: r.user_agent ?? undefined,
    };
  }
}

function accessExpiry(now: Date, t: TokenSet): Date | null {
  return t.expiresIn !== undefined ? new Date(now.getTime() + t.expiresIn * 1000) : null;
}
