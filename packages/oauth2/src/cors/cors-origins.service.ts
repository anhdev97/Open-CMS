import { Inject, Injectable } from '@nestjs/common';
import type { Kysely, Selectable } from 'kysely';
import { AuditService } from '../audit/audit.service';
import { OAUTH2_DB } from '../constants';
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
 * fragment or user info; `https` unless the host is `localhost` / `127.0.0.1`. Otherwise `422 invalid_origin`.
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
  // `new URL` drops a bare "?" / "#"; refuse them too, so what is stored is exactly what was meant.
  if (/[?#]/.test(raw)) fail();
  return u.origin;
}

/** Every redirect URI must be an absolute URL on `origin`, without a fragment; else `422 invalid_redirect_uri`. */
function checkRedirectUris(origin: string, uris: string[]): string[] {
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
  }
  return [...new Set(uris)];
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
 * Admin-managed CORS origins (spec goal 14), stored in `auth_cors_origins`. `allows()` reads a per-instance cache that
 * is re-read at most every 30 s and right after this instance's own writes. Each write also rebuilds the
 * `opencloudcms-storefront-web` client's redirect URIs from the origins allowed with customer scope.
 * Origins from code config (core's `cors.origins`) are merged in by core (content scope only).
 */
@Injectable()
export class CorsOriginsService {
  private cache?: { at: number; rows: CorsOrigin[] };
  private loading?: Promise<CorsOrigin[]>;

  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ProviderService) private readonly provider: ProviderService,
  ) {}

  async list(): Promise<CorsOrigin[]> {
    const rows = await this.db.selectFrom('auth_cors_origins').selectAll().orderBy('origin').execute();
    return rows.map(view);
  }

  async get(id: string): Promise<CorsOrigin | undefined> {
    const row = await this.db.selectFrom('auth_cors_origins').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? view(row) : undefined;
  }

  async create(input: CorsOriginInput, actorId: string): Promise<CorsOrigin> {
    const origin = normalizeOrigin(input.origin);
    const redirectUris = checkRedirectUris(origin, input.redirectUris ?? []);
    let row: Selectable<AuthCorsOriginsTable>;
    try {
      row = await this.db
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
    } catch (e) {
      if (isUniqueViolation(e)) throw taken();
      throw e;
    }
    const out = view(row);
    await this.audit.record({ type: 'cors.create', actorId, meta: { id: out.id, origin: out.origin, ...scopes(out) } });
    await this.afterWrite();
    return out;
  }

  async update(id: string, patch: CorsOriginPatch, actorId: string): Promise<CorsOrigin> {
    const cur = await this.get(id);
    if (!cur) throw notFound();
    const origin = patch.origin !== undefined ? normalizeOrigin(patch.origin) : cur.origin;
    const redirectUris = checkRedirectUris(origin, patch.redirectUris ?? cur.redirectUris);
    let row: Selectable<AuthCorsOriginsTable> | undefined;
    try {
      row = await this.db
        .updateTable('auth_cors_origins')
        .set({
          origin,
          label: patch.label ?? cur.label,
          allow_content: patch.allowContent ?? cur.allowContent,
          allow_customer: patch.allowCustomer ?? cur.allowCustomer,
          redirect_uris: redirectUris,
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
    } catch (e) {
      if (isUniqueViolation(e)) throw taken();
      throw e;
    }
    if (!row) throw notFound();
    const out = view(row);
    await this.audit.record({
      type: 'cors.update',
      actorId,
      meta: { id, origin: out.origin, ...(cur.origin !== out.origin ? { previousOrigin: cur.origin } : {}), ...scopes(out) },
    });
    await this.afterWrite();
    return out;
  }

  async remove(id: string, actorId: string): Promise<void> {
    const row = await this.db.deleteFrom('auth_cors_origins').where('id', '=', id).returning(['id', 'origin']).executeTakeFirst();
    if (!row) throw notFound();
    await this.audit.record({ type: 'cors.delete', actorId, meta: { id: row.id, origin: row.origin } });
    await this.afterWrite();
  }

  /** Whether `origin` (an `Origin` header value) may call the given API; read from the 30 s cache. */
  async allows(origin: string, scope: CorsScope): Promise<boolean> {
    if (!origin) return false;
    const wanted = origin.toLowerCase();
    const rows = await this.cached();
    return rows.some((r) => r.origin === wanted && (scope === 'content' ? r.allowContent : r.allowCustomer));
  }

  /** Redirect URIs of the origins allowed with customer scope: the web client's `redirect_uris`. */
  async webRedirectUris(): Promise<string[]> {
    const rows = await this.list();
    return [...new Set(rows.filter((r) => r.allowCustomer).flatMap((r) => r.redirectUris))];
  }

  private async cached(): Promise<CorsOrigin[]> {
    if (this.cache && Date.now() - this.cache.at < CORS_CACHE_MS) return this.cache.rows;
    return this.reload();
  }

  private reload(): Promise<CorsOrigin[]> {
    this.loading ??= this.list()
      .then((rows) => {
        this.cache = { at: Date.now(), rows };
        return rows;
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }

  private async afterWrite(): Promise<void> {
    // A load started before the write may hold old rows: wait for it, then read again.
    await this.loading?.catch(() => {});
    await this.reload();
    await this.provider.syncWebClient(await this.webRedirectUris());
  }
}

const scopes = (o: CorsOrigin) => ({ allowContent: o.allowContent, allowCustomer: o.allowCustomer, redirectUris: o.redirectUris });
const notFound = () => new AuthError('not_found', 404, 'CORS origin not found');
const taken = () => new AuthError('origin_taken', 409, 'Origin already exists');
