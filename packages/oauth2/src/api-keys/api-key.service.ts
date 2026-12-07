import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { AuditService } from '../audit/audit.service';
import { OAUTH2_DB } from '../constants';
import type { AuthApiKeysTable, AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { isPermission, type Permission } from '../permissions';
import { generateApiKey, hashSecret, parseApiKey } from './token';

export type ApiKey = {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  permissions: Permission[] | null;
  allowPublish: boolean;
  allowDelete: boolean;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
};

export type ApiKeyExpiryDays = 7 | 30 | 90 | 365;
export type ApiKeyCreateInput = {
  name: string;
  permissions?: Permission[] | null;
  allowPublish?: boolean;
  allowDelete?: boolean;
  /** Default 90; `null` = never expires. */
  expiresInDays?: ApiKeyExpiryDays | null;
};

const DAY_MS = 86_400_000;
const TOUCH_AFTER_MS = 60_000;

const toKey = (r: Selectable<AuthApiKeysTable>): ApiKey => ({
  id: r.id,
  userId: r.user_id,
  name: r.name,
  prefix: r.prefix,
  permissions: r.permissions === null ? null : r.permissions.filter(isPermission),
  allowPublish: r.allow_publish,
  allowDelete: r.allow_delete,
  expiresAt: r.expires_at,
  lastUsedAt: r.last_used_at,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
});

const eqHex = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Personal API keys for `/api/mcp` (spec 2026-12-06 Part 2). Only a SHA-256 of the secret is stored. */
@Injectable()
export class ApiKeyService {
  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** The token is returned here once and never stored. `userPermissions` bounds `input.permissions` (422). */
  async create(
    userId: string,
    input: ApiKeyCreateInput,
    userPermissions: readonly Permission[],
    actorMeta: { ip?: string; userAgent?: string } = {},
  ): Promise<ApiKey & { token: string }> {
    const requested = input.permissions ?? null;
    if (requested) {
      const extra = requested.find((p) => !userPermissions.includes(p));
      if (extra) throw new AuthError('validation_failed', 422, `permissions: ${extra} exceeds your own permissions`);
    }
    const days = input.expiresInDays === undefined ? 90 : input.expiresInDays;
    const expiresAt = days === null ? null : new Date(Date.now() + days * DAY_MS);
    const { token, prefix, secretHash } = generateApiKey();
    const row = await this.db.transaction().execute(async (trx) => {
      const r = await trx
        .insertInto('auth_api_keys')
        .values({
          user_id: userId,
          name: input.name,
          prefix,
          secret_hash: secretHash,
          permissions: requested ? sql`${requested}::text[]` as any : null,
          allow_publish: input.allowPublish ?? false,
          allow_delete: input.allowDelete ?? false,
          expires_at: expiresAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.audit.record(
        {
          type: 'api_key.created',
          userId,
          actorId: userId,
          ip: actorMeta.ip,
          userAgent: actorMeta.userAgent,
          meta: { keyId: r.id, name: r.name, prefix, permissions: requested, allowPublish: r.allow_publish, allowDelete: r.allow_delete, expiresAt },
        },
        trx,
      );
      return r;
    });
    return { ...toKey(row), token };
  }

  async listForUser(userId: string): Promise<ApiKey[]> {
    const rows = await this.db.selectFrom('auth_api_keys').selectAll().where('user_id', '=', userId).orderBy('created_at', 'desc').execute();
    return rows.map(toKey);
  }

  async listAll(): Promise<(ApiKey & { userEmail: string })[]> {
    const rows = await this.db
      .selectFrom('auth_api_keys as k')
      .innerJoin('auth_users as u', 'u.id', 'k.user_id')
      .selectAll('k')
      .select('u.email as user_email')
      .orderBy('k.created_at', 'desc')
      .execute();
    return rows.map(({ user_email, ...r }) => ({ ...toKey(r), userEmail: user_email }));
  }

  /** With `by.ownerId` only that user's key can be revoked; otherwise (or when it is not theirs) 404. Revoking twice is a no-op. */
  /** The owner of a key (revoked or not); unknown id → 404 `not_found`. */
  async ownerOf(id: string): Promise<string> {
    const row = await this.db.selectFrom('auth_api_keys').select('user_id').where('id', '=', id).executeTakeFirst();
    if (!row) throw new AuthError('not_found', 404, 'API key not found');
    return row.user_id;
  }

  async revoke(id: string, by: { actorId: string; ownerId?: string }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      let q = trx.selectFrom('auth_api_keys').select(['id', 'user_id', 'prefix', 'name']).where('id', '=', id);
      if (by.ownerId !== undefined) q = q.where('user_id', '=', by.ownerId);
      const key = await q.forUpdate().executeTakeFirst();
      if (!key) throw new AuthError('not_found', 404, 'API key not found');
      const r = await trx
        .updateTable('auth_api_keys')
        .set({ revoked_at: new Date() })
        .where('id', '=', id)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
      if (!r.numUpdatedRows) return;
      await this.audit.record(
        { type: 'api_key.revoked', userId: key.user_id, actorId: by.actorId, meta: { keyId: id, name: key.name, prefix: key.prefix } },
        trx,
      );
    });
  }

  /** Revokes every live key of the user (default reason: user disabled); returns how many. */
  async revokeAllForUser(
    userId: string,
    trx?: Transaction<AuthTables>,
    by: { actorId?: string; reason?: string } = {},
  ): Promise<number> {
    const run = async (t: Transaction<AuthTables>): Promise<number> => {
      const rows = await t
        .updateTable('auth_api_keys')
        .set({ revoked_at: new Date() })
        .where('user_id', '=', userId)
        .where('revoked_at', 'is', null)
        .returning(['id', 'prefix'])
        .execute();
      for (const k of rows) {
        await this.audit.record(
          { type: 'api_key.revoked', userId, actorId: by.actorId, meta: { keyId: k.id, prefix: k.prefix, reason: by.reason ?? 'user_disabled' } },
          t,
        );
      }
      return rows.length;
    };
    return trx ? run(trx) : this.db.transaction().execute(run);
  }

  /** The key behind a raw `occ_…` token, or null (unparsable, unknown, wrong secret, revoked, expired). */
  async verify(raw: string): Promise<{ key: ApiKey } | null> {
    const parsed = parseApiKey(raw);
    if (!parsed) return null;
    const row = await this.db.selectFrom('auth_api_keys').selectAll().where('prefix', '=', parsed.prefix).executeTakeFirst();
    if (!row) return null;
    if (!eqHex(hashSecret(parsed.secret), row.secret_hash)) return null;
    if (row.revoked_at || (row.expires_at && row.expires_at.getTime() <= Date.now())) return null;
    if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > TOUCH_AFTER_MS) {
      const now = new Date();
      await this.db
        .updateTable('auth_api_keys')
        .set({ last_used_at: now })
        .where('id', '=', row.id)
        .where((eb) => eb.or([eb('last_used_at', 'is', null), eb('last_used_at', '<', new Date(now.getTime() - TOUCH_AFTER_MS))]))
        .execute();
      row.last_used_at = now;
    }
    return { key: toKey(row) };
  }
}
