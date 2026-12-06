import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { AuditService, type AuditEvent } from '../audit/audit.service';
import { CORS_CONFIG_ORIGINS, OAUTH2_DB } from '../constants';
import type { AuthCorsOriginsTable, AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { ProviderService } from '../provider/provider.service';

export type CorsScope = 'content' | 'customer';

export interface CorsOrigin {
  id: string;
  origin: string;
  label: string;
  allowContent: boolean;
  allowCustomer: boolean;
  redirectUris: string[];
}

export interface CorsOriginInput {
  origin: string;
  label?: string;
  allowContent?: boolean;
  allowCustomer?: boolean;
  redirectUris?: string[];
}

export type CorsOriginPatch = Partial<CorsOriginInput>;

/** Per-instance cache lifetime: a change made on another instance applies here within this time. */
export const CORS_CACHE_MS = 30_000;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * `scheme://host[:port]` → its normalized form (lower-case, default port dropped, no trailing `/`). No path, query,
 * fragment or user info, no wildcard and no trailing-dot host; `https` unless the host is `localhost` / `127.0.0.1`.
 * Otherwise `422 invalid_origin`.
 */
export function normalizeOrigin(raw: string): string {
  const fail = (): never => {
    throw new AuthError('invalid_origin', 422, 'Origin must be https://host[:port] (http only for localhost)');
  };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return fail();
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail();
  if (u.protocol === 'http:' && !LOCAL_HOSTS.has(u.hostname)) fail();
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/') fail();
  if (u.hostname.includes('*') || u.hostname.endsWith('.')) fail();
  // `new URL` drops a bare "?" / "#"; refuse them too, so what is stored is exactly what was meant.
  if (/[?#]/.test(raw)) fail();
  return u.origin;
}

/**
 * Every redirect URI must be an absolute URL on `origin`, without a fragment or user info; else
 * `422 invalid_redirect_uri`. Returned normalized (`URL.href`: lower-case scheme and host) and de-duplicated.
 */
function checkRedirectUris(origin: string, uris: string[]): string[] {
  const out: string[] = [];
  for (const uri of uris) {
    let u: URL | undefined;
    try {
      u = new URL(uri);
    } catch {
      /* refused below */
    }
    if (!u || u.origin !== origin || u.hash || uri.includes('#') || u.username || u.password) {
      throw new AuthError('invalid_redirect_uri', 422, `Redirect URI must be on ${origin}: ${uri}`);
    }
    out.push(u.href);
  }
  return [...new Set(out)];
}

const view = (r: Selectable<AuthCorsOriginsTable>): CorsOrigin => ({
  id: r.id,
  origin: r.origin,
  label: r.label,
  allowContent: r.allow_content,
  allowCustomer: r.allow_customer,
  redirectUris: r.redirect_uris ?? [],
});

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505';

/**
 * Admin-managed CORS origins (spec goal 14), stored in `auth_cors_origins`, plus the read-only origins of code config
 * (`cors.origins`, content scope). `allows()` reads a per-instance cache that is re-read at most every 30 s and right
 * after this instance's own writes; a failed re-read keeps the last good list (none yet: config origins only). Writes are serialized (advisory
 * transaction lock): row, audit event and the `opencloudcms-storefront-web` client's redirect URIs (from the origins
 * allowed with customer scope) change together.
 */
@Injectable()
export class CorsOriginsService {
  private readonly logger = new Logger('OAuth2');
  private readonly configOrigins: string[];
  private cache?: { at: number; rows: CorsOrigin[] };
  private loading?: Promise<CorsOrigin[]>;

  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ProviderService) private readonly provider: ProviderService,
    @Inject(CORS_CONFIG_ORIGINS) configOrigins: string[],
  ) {
    this.configOrigins = [...new Set(configOrigins.map((o) => this.normalizeConfig(o)).filter((o): o is string => !!o))];
  }

  /** Origins from code config, normalized (read-only in the admin). */
  config(): string[] {
    return [...this.configOrigins];
  }

  async list(): Promise<CorsOrigin[]> {
    const rows = await this.db.selectFrom('auth_cors_origins').selectAll().orderBy('origin').execute();
    return rows.map(view);
  }

  async create(input: CorsOriginInput, actorId: string): Promise<CorsOrigin> {
    const origin = normalizeOrigin(input.origin);
    const redirectUris = checkRedirectUris(origin, input.redirectUris ?? []);
    return this.write(async (trx) => {
      const row = await trx
        .insertInto('auth_cors_origins')
        .values({
          origin,
          label: input.label ?? '',
          allow_content: input.allowContent ?? false,
          allow_customer: input.allowCustomer ?? false,
          redirect_uris: redirectUris,
          created_at: new Date(),
          updated_at: new Date(),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const out = view(row);
      return { out, audit: { type: 'cors.create', actorId, meta: { id: out.id, origin: out.origin, ...scopes(out) } } };
    });
  }

  async update(id: string, patch: CorsOriginPatch, actorId: string): Promise<CorsOrigin> {
    const origin = patch.origin !== undefined ? normalizeOrigin(patch.origin) : undefined;
    return this.write(async (trx) => {
      // Read under the write lock: concurrent patches of one row apply one after the other, none is lost.
      const curRow = await trx.selectFrom('auth_cors_origins').selectAll().where('id', '=', id).executeTakeFirst();
      if (!curRow) throw notFound();
      const cur = view(curRow);
      const nextOrigin = origin ?? cur.origin;
      const redirectUris = checkRedirectUris(nextOrigin, patch.redirectUris ?? cur.redirectUris);
      const row = await trx
        .updateTable('auth_cors_origins')
        .set({
          origin: nextOrigin,
          label: patch.label ?? cur.label,
          allow_content: patch.allowContent ?? cur.allowContent,
          allow_customer: patch.allowCustomer ?? cur.allowCustomer,
          redirect_uris: redirectUris,
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const out = view(row);
      return {
        out,
        audit: {
          type: 'cors.update',
          actorId,
          meta: { id, origin: out.origin, ...(cur.origin !== out.origin ? { previousOrigin: cur.origin } : {}), ...scopes(out) },
        },
      };
    });
  }

  async remove(id: string, actorId: string): Promise<void> {
    await this.write(async (trx) => {
      const row = await trx.deleteFrom('auth_cors_origins').where('id', '=', id).returning(['id', 'origin']).executeTakeFirst();
      if (!row) throw notFound();
      return { out: undefined, audit: { type: 'cors.delete', actorId, meta: { id: row.id, origin: row.origin } } };
    });
  }

  /**
   * Whether `origin` (an `Origin` header value) may call the given API: stored origins with that scope, and for
   * `content` also the code-config origins. Stored origins come from the 30 s cache.
   */
  async allows(origin: string, scope: CorsScope): Promise<boolean> {
    if (!origin) return false;
    const wanted = origin.toLowerCase();
    if (scope === 'content' && this.configOrigins.includes(wanted)) return true;
    const rows = await this.cached();
    return rows.some((r) => r.origin === wanted && (scope === 'content' ? r.allowContent : r.allowCustomer));
  }

  /** Redirect URIs of the origins allowed with customer scope: the web client's `redirect_uris`. */
  async webRedirectUris(db: Kysely<AuthTables> = this.db): Promise<string[]> {
    const rows = await db
      .selectFrom('auth_cors_origins')
      .select('redirect_uris')
      .where('allow_customer', '=', true)
      .orderBy('origin')
      .execute();
    return [...new Set(rows.flatMap((r) => r.redirect_uris ?? []))];
  }

  /**
   * One serialized write: advisory transaction lock, the change and its audit event, then the web client rebuilt from
   * what is stored now, all committed together; then this instance's cache is re-read.
   */
  private async write<T>(change: (trx: Transaction<AuthTables>) => Promise<{ out: T; audit: AuditEvent }>): Promise<T> {
    let out: T;
    try {
      out = await this.db.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(hashtext('opencloudcms.auth_cors_origins'))`.execute(trx);
        const r = await change(trx);
        await this.audit.record(r.audit, trx);
        await this.provider.syncWebClient(await this.webRedirectUris(trx), trx);
        return r.out;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw taken();
      throw e;
    }
    // A load started before the write may hold old rows: wait for it, then read again.
    await this.loading?.catch(() => {});
    await this.reload();
    return out;
  }

  private async cached(): Promise<CorsOrigin[]> {
    if (this.cache && Date.now() - this.cache.at < CORS_CACHE_MS) return this.cache.rows;
    return this.reload();
  }

  /**
   * Re-reads the stored origins; on failure keeps serving the last good list. When there is none yet (the DB is
   * down at cold start) it serves no stored origins — content scope then allows the code-config origins only and
   * customer scope allows none — and nothing is cached, so the next call reads again.
   */
  private reload(): Promise<CorsOrigin[]> {
    this.loading ??= this.list()
      .then((rows) => {
        this.cache = { at: Date.now(), rows };
        return rows;
      })
      .catch((e: unknown) => {
        const msg = (e as Error)?.message ?? String(e);
        if (!this.cache) {
          this.logger.error(`Reading CORS origins failed; serving the config origins only until it succeeds: ${msg}`);
          return [];
        }
        this.logger.error(`Reading CORS origins failed; keeping the last list: ${msg}`);
        return this.cache.rows;
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }

  /** Config entries keep working as before: the admin's rules where they parse, else the plain URL origin. */
  private normalizeConfig(raw: string): string | undefined {
    try {
      return normalizeOrigin(raw);
    } catch {
      try {
        const u = new URL(raw.trim());
        if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
      } catch {
        /* skipped below */
      }
      this.logger.warn(`Ignoring invalid cors.origins entry: ${raw}`);
      return undefined;
    }
  }
}

const scopes = (o: CorsOrigin) => ({ allowContent: o.allowContent, allowCustomer: o.allowCustomer, redirectUris: o.redirectUris });
const notFound = () => new AuthError('not_found', 404, 'CORS origin not found');
const taken = () => new AuthError('origin_taken', 409, 'Origin already exists');
