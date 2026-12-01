import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost, ModuleRef } from '@nestjs/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import { buildClients, clientMetadata, realmOf, webClientSpec } from '../clients/clients';
import type { OAuth2Config } from '../config/schema';
import {
  AUTH_SETTINGS, CORE_READY, OAUTH2_CONFIG, OAUTH2_DB, STOREFRONT_CLIENT_ID, STOREFRONT_WEB_CLIENT_ID, type CoreReady,
} from '../constants';
import { AuthHookRunner } from '../customers/auth-hooks';
import { CustomerService } from '../customers/customer.service';
import type { AuthTables } from '../db/types';
import { deriveKey } from '../security/crypto';
import type { AuthSettingsProvider } from '../settings/settings.provider';
import { BootstrapService } from '../setup/bootstrap.service';
import { UserService, type GrantRevoker } from '../users/user.service';
import { createKyselyAdapter, type AdapterConstructor, type AdapterPayload } from './kysely.adapter';
import {
  createProvider,
  providerMountHandlers,
  TtlSnapshot,
  upsertAdminClient,
  withClientFinder,
  type CodeExchange,
  type OidcProvider,
} from './provider.factory';
import { ensureSigningKey } from './signing-keys';

@Injectable()
export class ProviderService implements OnModuleInit, GrantRevoker {
  private readonly logger = new Logger('OAuth2');
  private readonly adapter: AdapterConstructor;
  private instance?: OidcProvider;

  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(AUTH_SETTINGS) private readonly settings: AuthSettingsProvider,
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    // UserService/BootstrapService depend on GRANT_REVOKER (= this service); resolve them lazily.
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {
    this.adapter = createKyselyAdapter(db);
  }

  get provider(): OidcProvider {
    if (!this.instance) throw new Error('oidc-provider is not initialised yet');
    return this.instance;
  }

  async onModuleInit(): Promise<void> {
    await this.moduleRef.get<CoreReady>(CORE_READY, { strict: false }).wait();
    const jwks = await ensureSigningKey(this.db, deriveKey(this.cfg.secret, 'key'));
    await upsertAdminClient(this.db, this.cfg);
    // The web client row is only written while the storefront is on (findAdapterClient ignores it otherwise).
    const webRedirectUris = this.cfg.storefront.enabled ? await this.webRedirectUrisFromCors() : [];
    if (this.cfg.storefront.enabled) await this.syncWebClient(webRedirectUris);
    const users = this.moduleRef.get(UserService, { strict: false });
    const customers = this.moduleRef.get(CustomerService, { strict: false });
    this.instance = await createProvider({
      cfg: this.cfg,
      adapter: withClientFinder(this.adapter, (id) => this.findAdapterClient(id)),
      jwks,
      clients: buildClients(this.cfg, webRedirectUris),
      ttls: await TtlSnapshot.create(() => this.settings.getTtls()),
      findUser: (id) => users.findById(id),
      findCustomer: (id) => customers.findById(id),
      customerTtls: () => this.cfg.storefront.ttl,
      onCodeExchanged: (e) => this.afterCodeExchange(e),
    });
    await this.moduleRef.get(BootstrapService, { strict: false }).run();

    const http = this.adapterHost?.httpAdapter;
    if (!http) {
      this.logger.warn('No HTTP adapter; oidc-provider is not mounted at /oauth2');
      return;
    }
    http.getInstance().use('/oauth2', ...providerMountHandlers(this.cfg.publicUrl, this.instance.callback()));
  }

  /**
   * `afterSignIn` for customer sign-ins of the public clients (mobile, web): fired once, when the client exchanges
   * its authorization code (never on refresh). The site's BFF (`opencloudcms-storefront`) fires its own in its
   * callback, so it is skipped here; admin-realm codes are not customer sign-ins.
   */
  private async afterCodeExchange(e: CodeExchange): Promise<void> {
    if (realmOf(e.clientId) !== 'customer' || e.clientId === STOREFRONT_CLIENT_ID) return;
    try {
      const customer = await this.moduleRef.get(CustomerService, { strict: false }).findById(e.accountId);
      if (!customer || customer.status !== 'active') return;
      await this.moduleRef.get(AuthHookRunner, { strict: false }).after('afterSignIn', customer, {
        db: this.db,
        ip: e.ip,
        userAgent: e.userAgent,
        method: e.amr?.includes('pwd') ? 'password' : 'otp',
        clientId: e.clientId,
      });
    } catch (err) {
      this.logger.warn(`afterSignIn after code exchange failed: ${(err as Error)?.name ?? 'Error'}`);
    }
  }

  /** Destroys one Grant and every code/token issued under it (a public client's logout). */
  async revokeGrant(grantId: string): Promise<void> {
    await new this.adapter('Grant').revokeByGrantId(grantId);
    await new this.adapter('Grant').destroy(grantId);
  }

  /**
   * Stores the `opencloudcms-storefront-web` client's metadata (public, PKCE, refresh tokens) with these redirect
   * URIs (also its post-logout URIs) in auth_oauth_clients. The client is not a static provider client: the
   * provider reads this row through the adapter on every request (findAdapterClient), so the change applies on
   * every instance without restart. An empty list makes the client unknown. `trx`: write inside the caller's
   * transaction (CorsOriginsService serializes its writes with this).
   */
  async syncWebClient(redirectUris: string[], trx?: Transaction<AuthTables>): Promise<void> {
    const uris = [...new Set(redirectUris)];
    const json = JSON.stringify(clientMetadata(webClientSpec(this.cfg, uris)));
    await (trx ?? this.db)
      .insertInto('auth_oauth_clients')
      .values({ client_id: STOREFRONT_WEB_CLIENT_ID, metadata: json, created_at: new Date(), updated_at: new Date() })
      .onConflict((oc) => oc.column('client_id').doUpdateSet({ metadata: json, updated_at: new Date() }))
      .execute();
  }

  /**
   * The provider's `Client` adapter lookup: only the web client, only with the storefront enabled and at least
   * one redirect URI. Every other client is static (or does not exist). Only the stored `redirect_uris` are read;
   * the metadata is rebuilt from the fixed web spec, so a hand-edited row cannot change the client's auth method,
   * scopes or grant types.
   */
  private async findAdapterClient(id: string): Promise<AdapterPayload | undefined> {
    if (!this.cfg.storefront.enabled || id !== STOREFRONT_WEB_CLIENT_ID) return undefined;
    const row = await this.db
      .selectFrom('auth_oauth_clients')
      .select('metadata')
      .where('client_id', '=', STOREFRONT_WEB_CLIENT_ID)
      .executeTakeFirst();
    const stored = (typeof row?.metadata === 'string' ? JSON.parse(row.metadata) : row?.metadata) as
      | { redirect_uris?: unknown }
      | undefined;
    const uris = Array.isArray(stored?.redirect_uris)
      ? [...new Set(stored.redirect_uris.filter((u): u is string => typeof u === 'string'))]
      : [];
    if (uris.length === 0) return undefined;
    return clientMetadata(webClientSpec(this.cfg, uris)) as AdapterPayload;
  }

  /** Redirect URIs of the admin-managed origins allowed for the customer API (goal 14). */
  private async webRedirectUrisFromCors(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('auth_cors_origins')
      .select('redirect_uris')
      .where('allow_customer', '=', true)
      .orderBy('origin')
      .execute();
    return rows.flatMap((r) => r.redirect_uris ?? []);
  }

  /**
   * Destroys every Grant of `userId` except `opts.exceptGrantId` (the current BFF session's, on an own
   * password change), all codes/tokens issued under them, and the user's provider Sessions. Uses
   * OAUTH2_DB directly (never a caller's transaction) so it also works before the Provider exists.
   */
  async revokeAllGrants(userId: string, opts: { exceptGrantId?: string } = {}): Promise<void> {
    let q = this.db
      .selectFrom('auth_oidc_payloads')
      .select('id')
      .where('kind', '=', 'Grant')
      .where(sql<string>`payload->>'accountId'`, '=', userId);
    if (opts.exceptGrantId) q = q.where('id', '<>', opts.exceptGrantId);
    for (const { id } of await q.execute()) {
      await new this.adapter('Grant').revokeByGrantId(id);
      await new this.adapter('Grant').destroy(id);
    }
    await this.destroyProviderSessions(userId);
  }

  /**
   * C1: the provider `_session` must not outlive the BFF session (logout, idle/absolute expiry, user no
   * longer active). The BFF always sends prompt=login, so provider Sessions only matter during an
   * interaction; destroying all of the user's is safe.
   */
  async destroyProviderSessions(userId: string): Promise<void> {
    await this.db
      .deleteFrom('auth_oidc_payloads')
      .where('kind', '=', 'Session')
      .where(sql<string>`payload->>'accountId'`, '=', userId)
      .execute();
  }
}
