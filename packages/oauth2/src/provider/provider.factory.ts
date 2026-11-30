import { hkdfSync } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Kysely } from 'kysely';
import { ADMIN_SCOPES, clientMetadata, realmOf, storefrontClientSecret, type ClientSpec } from '../clients/clients';
import type { OAuth2Config, StorefrontTtls, Ttls } from '../config/schema';
import { ADMIN_CLIENT_ID, STOREFRONT_WEB_CLIENT_ID } from '../constants';
import type { Customer } from '../customers/customer.service';
import type { AuthTables } from '../db/types';
import { deriveKey } from '../security/crypto';
import type { AuthUser } from '../users/user.service';
import type { AdapterConstructor, AdapterPayload } from './kysely.adapter';
import type { JWK } from './signing-keys';

/** The part of oidc-provider's `Provider` (a Koa app) this package relies on. */
export interface OidcProvider {
  issuer: string;
  proxy: boolean;
  callback(): (req: unknown, res: unknown) => unknown;
  use(fn: (ctx: any, next: () => Promise<void>) => Promise<void>): unknown;
  interactionDetails(req: unknown, res: unknown): Promise<any>;
  interactionFinished(req: unknown, res: unknown, result: unknown, opts?: unknown): Promise<void>;
  interactionResult(req: unknown, res: unknown, result: unknown, opts?: unknown): Promise<string>;
  Grant: any;
  Session: any;
  [key: string]: any;
}

export type OidcProviderClass = new (issuer: string, configuration: Record<string, unknown>) => OidcProvider;

let cachedProvider: OidcProviderClass | undefined;
let cachedErrors: Record<string, any> | undefined;
let cachedPolicy: { base(): any; Check: any } | undefined;

// A real dynamic import that tsc (module: commonjs) does not rewrite into require().
const dynamicImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;

/**
 * oidc-provider is ESM-only. Node 22 can require() it synchronously; if that is ever refused
 * (e.g. the package gains top-level await) fall back to a native dynamic import. Cached once.
 */
export async function loadOidcProvider(): Promise<OidcProviderClass> {
  if (cachedProvider) return cachedProvider;
  let mod: any;
  try {
    mod = require('oidc-provider');
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== 'ERR_REQUIRE_ESM' && code !== 'ERR_REQUIRE_ASYNC_MODULE') throw e;
    mod = await dynamicImport('oidc-provider');
  }
  cachedProvider = (mod.Provider ?? mod.default) as OidcProviderClass;
  cachedErrors = mod.errors;
  cachedPolicy = mod.interactionPolicy;
  return cachedProvider;
}

/** oidc-provider's `errors` export; available once loadOidcProvider() has run (always before a Provider exists). */
function oidcErrors(): Record<string, any> {
  if (!cachedErrors) throw new Error('oidc-provider is not loaded');
  return cachedErrors;
}

/** oidc-provider's `interactionPolicy` export; available once loadOidcProvider() has run. */
function interactionPolicy(): { base(): any; Check: any } {
  if (!cachedPolicy) throw new Error('oidc-provider is not loaded');
  return cachedPolicy;
}

/** R16: the provider's keygrip key sits one HKDF level below the `cookie` key that seals oc_login. */
export function providerCookieKey(secret: Buffer): string {
  return Buffer.from(hkdfSync('sha256', deriveKey(secret, 'cookie'), Buffer.alloc(0), 'oidc-provider/keygrip', 32)).toString(
    'base64url',
  );
}

export { ADMIN_SCOPES };

export function issuerFor(cfg: Pick<OAuth2Config, 'publicUrl'>): string {
  return `${cfg.publicUrl}/oauth2`;
}

export function adminClientSecret(cfg: Pick<OAuth2Config, 'secret'>): string {
  return deriveKey(cfg.secret, 'client-secret').toString('base64url');
}

export function adminClientMetadata(cfg: Pick<OAuth2Config, 'secret' | 'publicUrl'>): Record<string, unknown> {
  return {
    client_id: ADMIN_CLIENT_ID,
    client_secret: adminClientSecret(cfg),
    token_endpoint_auth_method: 'client_secret_basic',
    redirect_uris: [`${cfg.publicUrl}/api/auth/callback`],
    post_logout_redirect_uris: [`${cfg.publicUrl}/admin/login`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    id_token_signed_response_alg: 'ES256',
  };
}

/**
 * Spec §6.1 step 3. Stores the metadata without `client_secret`; returns the full metadata (with secret)
 * that is handed to the provider as a static client.
 */
export async function upsertAdminClient(
  db: Kysely<AuthTables>,
  cfg: Pick<OAuth2Config, 'secret' | 'publicUrl'>,
): Promise<Record<string, unknown>> {
  const metadata = adminClientMetadata(cfg);
  // The secret is derived from OPENCLOUDCMS_SECRET on every boot; never persist it.
  const { client_secret: _secret, ...stored } = metadata;
  const json = JSON.stringify(stored);
  await db
    .insertInto('auth_oauth_clients')
    .values({ client_id: ADMIN_CLIENT_ID, metadata: json, created_at: new Date(), updated_at: new Date() })
    .onConflict((oc) => oc.column('client_id').doUpdateSet({ metadata: json, updated_at: new Date() }))
    .execute();
  return metadata;
}

/**
 * oidc-provider calls `ttl.*` synchronously, while AuthSettingsProvider.getTtls() is async (spec D7).
 * The snapshot is loaded at boot and refreshed by a provider middleware at the start of every
 * /oauth2 request, so every token/session issued in a request uses the settings read in that request.
 */
export class TtlSnapshot {
  constructor(
    private readonly load: () => Promise<Ttls>,
    public current: Ttls,
  ) {}

  static async create(load: () => Promise<Ttls>): Promise<TtlSnapshot> {
    return new TtlSnapshot(load, await load());
  }

  async refresh(): Promise<void> {
    this.current = await this.load();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProviderConfigDeps {
  cfg: OAuth2Config;
  adapter: AdapterConstructor;
  jwks: JWK[];
  /**
   * Every client of the instance (buildClients). All but the web client are static provider clients; the
   * web client is served through the adapter (auth_oauth_clients) so its redirect URIs change without restart.
   */
  clients: ClientSpec[];
  ttls: TtlSnapshot;
  findUser(id: string): Promise<AuthUser | undefined>;
  findCustomer(id: string): Promise<Customer | undefined>;
  customerTtls(): StorefrontTtls;
  /**
   * Called once per successful `authorization_code` exchange at /oauth2/token (never for refresh), after the
   * tokens were issued and before the answer is sent. Errors are logged by the caller's own code; a throw here
   * is swallowed so the client still gets its tokens.
   */
  onCodeExchanged?(e: CodeExchange): Promise<void>;
}

/** A successful authorization-code exchange (see ProviderConfigDeps.onCodeExchanged). */
export interface CodeExchange {
  clientId: string;
  accountId: string;
  /** `amr` of the login result the code was issued for (Ruling R2: customer interactions set ['otp'] | ['pwd']). */
  amr?: string[];
  ip?: string;
  userAgent?: string;
}

/** Static provider clients (with their derived secrets): every spec except the adapter-served web client. */
export function staticClients(cfg: Pick<OAuth2Config, 'secret' | 'publicUrl'>, clients: ClientSpec[]): Record<string, unknown>[] {
  return clients
    .filter((c) => c.id !== STOREFRONT_WEB_CLIENT_ID)
    .map((c) => {
      if (c.id === ADMIN_CLIENT_ID) return adminClientMetadata(cfg);
      const meta = clientMetadata(c);
      return c.kind === 'confidential' ? { ...meta, client_secret: storefrontClientSecret(cfg) } : meta;
    });
}

const firstIdentifier = (c: Customer, kind: 'email' | 'phone') =>
  c.identifiers.find((i) => i.kind === kind && i.verified) ?? c.identifiers.find((i) => i.kind === kind);

/**
 * The client a provider call acts for: `ctx.oidc.client`, cross-checked against the token/code's own
 * clientId when there is one. Any doubt → undefined (no realm, no account).
 */
function clientIdOf(ctx: any, source?: { clientId?: string }): string | undefined {
  const fromCtx: string | undefined = ctx?.oidc?.client?.clientId;
  const fromSource = source?.clientId;
  if (fromCtx && fromSource && fromCtx !== fromSource) return undefined;
  return fromCtx ?? fromSource;
}

export function buildProviderConfig(d: ProviderConfigDeps): Record<string, unknown> {
  const t = () => d.ttls.current;
  const specs = new Map(d.clients.map((c) => [c.id, c]));
  const specOf = (client: { clientId?: string } | undefined) => (client?.clientId ? specs.get(client.clientId) : undefined);
  const isCustomer = (client: { clientId?: string } | undefined) => specOf(client)?.realm === 'customer';
  const c = () => d.customerTtls();
  // ttl.* receive `(ctx, token, client)` in v9; customer clients use storefront.ttl, everything else the admin settings.
  // `client` is undefined for artifacts built without one (e.g. the Grant from loadExistingGrant): fall back to the
  // artifact's own clientId.
  const perClient = (admin: () => number, customer: () => number) =>
    (_ctx: unknown, token?: { clientId?: string }, client?: { clientId?: string }) =>
      isCustomer(client ?? token) ? customer() : admin();
  const refreshTtl = perClient(
    () => Math.min(t().refreshToken, t().sessionAbsolute),
    () => Math.min(c().refreshToken, c().sessionAbsolute),
  );

  const { base, Check } = interactionPolicy();
  const policy = base();
  // Realm isolation for the shared `_session` cookie: a session whose account findAccount() does not resolve
  // for this client (other realm, or gone) must authenticate again; without this check oidc-provider would
  // skip the login prompt (session.accountId is set) and fail later, or worse.
  policy.get('login').checks.add(
    new Check('account_not_in_realm', 'End-User authentication is required', (ctx: any) =>
      ctx.oidc.session.accountId && !ctx.oidc.account ? Check.REQUEST_PROMPT : Check.NO_NEED_TO_PROMPT,
    ),
  );
  // v9 requires a consent result for every native-client authorization (a foreign app claiming the same custom
  // scheme must not get a code silently from the browser session). All clients are first-party and have no
  // consent screen, so the same protection is kept as a login: a native client needs a login in this very
  // authorization request.
  policy.get('consent').checks.remove('native_client_prompt');
  policy.get('login').checks.add(
    new Check('native_client_login', 'native clients require End-User authentication', (ctx: any) =>
      ctx.oidc.client.applicationType === 'native' && !ctx.oidc.result?.login ? Check.REQUEST_PROMPT : Check.NO_NEED_TO_PROMPT,
    ),
  );

  return {
    adapter: d.adapter,
    clients: staticClients(d.cfg, d.clients),
    jwks: { keys: d.jwks },
    cookies: {
      keys: [providerCookieKey(d.cfg.secret)],
      // oidc-provider scopes the `_interaction` cookie to the interaction URL's path (/admin/login),
      // which the browser would not send to the Nest routes at /oauth2/interaction/:uid. A `path` in
      // cookies.short overrides that (the `_interaction_resume` cookie still sets its own path).
      short: { path: '/oauth2/interaction' },
    },
    scopes: [...new Set(d.clients.flatMap((s) => [...s.scopes]))],
    claims: {
      // R2: `amr` of the login result (customer interactions: ['otp'] | ['pwd']) is carried in the ID token.
      openid: ['sub', 'amr'],
      email: ['email', 'email_verified'],
      profile: ['name'],
      phone: ['phone_number', 'phone_number_verified'],
    },
    pkce: { required: () => true },
    features: {
      devInteractions: { enabled: false },
      // Pinned to v9's default policy (set explicitly so the provider does not log its NOTICE): a client
      // may only revoke its own tokens.
      revocation: {
        enabled: true,
        allowedPolicy: async (_ctx: unknown, client: any, token: any) => {
          if (token.clientId !== client.clientId) {
            if (client.clientAuthMethod === 'none') return false;
            throw new (oidcErrors().InvalidRequest)('client is not authorized to revoke the presented token');
          }
          return true;
        },
      },
      rpInitiatedLogout: { enabled: true },
    },
    rotateRefreshToken: true,
    // R12: oidc-provider strips offline_access unless prompt=consent; the admin client always gets one.
    // The same for every configured client (admin, storefront BFF, mobile, web): refresh tokens are bound to the grant.
    issueRefreshToken: async (_ctx: unknown, client: any, _source: unknown) =>
      !!specOf(client)?.refreshTokens && client.grantTypeAllowed('refresh_token'),
    // R13: v9 binds codes/tokens without offline_access (stripped, see R12) to the provider Session. For
    // the configured clients the BFF session (idle/absolute, §6.5) or the grant (mobile/web refresh tokens)
    // is the single source of truth instead; explicit revocation (revokeAllGrants) still deletes Grants and
    // Sessions. Anything else keeps v9's default.
    expiresWithSession: async (_ctx: unknown, source: any) =>
      specs.get(source.clientId)?.refreshTokens ? false : !source.scopes.has('offline_access'),
    ttl: {
      AccessToken: perClient(() => t().accessToken, () => c().accessToken),
      IdToken: perClient(() => t().accessToken, () => c().accessToken),
      AuthorizationCode: () => t().authorizationCode,
      // v9 default kept for public browser clients (the web client): a rotated refresh token keeps the remaining
      // lifetime of the one it replaces, so a stolen-and-rotated browser token cannot live forever. Native (mobile)
      // and confidential clients get a full (clamped) lifetime on every rotation.
      RefreshToken: (ctx: any, token: any, client?: any) => {
        const rotated = ctx?.oidc?.entities?.RotatedRefreshToken;
        if (
          rotated
          && client?.applicationType === 'web'
          && client?.clientAuthMethod === 'none'
          && !token?.isSenderConstrained?.()
        ) {
          return rotated.remainingTTL;
        }
        return refreshTtl(ctx, token, client);
      },
      Interaction: () => t().interaction,
      Session: () => t().sessionAbsolute,
      Grant: perClient(() => t().sessionAbsolute, () => c().sessionAbsolute),
    },
    interactions: {
      policy,
      url: (ctx: any, interaction: { uid: string }) => {
        const spec = specOf(ctx.oidc?.client);
        if (!spec) throw new Error('interaction for an unknown client');
        return `${spec.loginPath}?uid=${interaction.uid}`;
      },
    },
    // Realm isolation: the account is looked up in the realm of the client the call acts for, never in another.
    findAccount: async (ctx: unknown, sub: string, source?: { clientId?: string }) => {
      if (!UUID.test(sub)) return undefined;
      const realm = realmOf(clientIdOf(ctx, source));
      if (realm === 'admin') {
        const user = await d.findUser(sub);
        if (!user || user.status !== 'active') return undefined;
        return {
          accountId: user.id,
          claims: async () => ({ sub: user.id, email: user.email, name: user.name }),
        };
      }
      if (realm === 'customer') {
        const customer = await d.findCustomer(sub);
        if (!customer || customer.status !== 'active') return undefined;
        return {
          accountId: customer.id,
          claims: async () => {
            const email = firstIdentifier(customer, 'email');
            const phone = firstIdentifier(customer, 'phone');
            return {
              sub: customer.id,
              ...(customer.name ? { name: customer.name } : undefined),
              ...(email ? { email: email.value, email_verified: email.verified } : undefined),
              ...(phone ? { phone_number: phone.value, phone_number_verified: phone.verified } : undefined),
            };
          },
        };
      }
      return undefined;
    },
    loadExistingGrant: async (ctx: any) => {
      const { client, session, account, result, provider } = ctx.oidc;
      const grantId: string | undefined = result?.consent?.grantId || session.grantIdFor(client.clientId);
      let grant = grantId ? await provider.Grant.find(grantId) : undefined;
      const spec = specOf(client);
      if (!spec || !account) return grant;
      if (grant && (grant.accountId !== account.accountId || grant.clientId !== client.clientId)) grant = undefined;
      if (!grant) grant = new provider.Grant({ clientId: client.clientId, accountId: account.accountId });
      grant.addOIDCScope(spec.scopes.join(' '));
      await grant.save();
      return grant;
    },
    renderError: async (ctx: any, out: Record<string, unknown>) => {
      ctx.type = 'json';
      ctx.body = { error: out.error, error_description: out.error_description };
    },
  };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * For an http public URL the provider does not trust X-Forwarded-* (`proxy` is only on for https), so it builds
 * issuer-relative URLs (discovery endpoints, redirects) from `Host`. The BFF reaches the provider on the
 * loopback address (internalFetch) and Node's fetch cannot set `Host`, so its X-Forwarded-Host (the public
 * host) is applied as `Host` here. Only for loopback peers, and only when it equals the public URL's host: any
 * other value (a client header passed through by a same-host proxy) is ignored and the request keeps its Host.
 */
export function loopbackForwardedHost(publicUrl: string) {
  const publicHost = new URL(publicUrl).host;
  return (req: IncomingMessage, _res: unknown, next: () => void): void => {
    const forwarded = req.headers['x-forwarded-host'];
    if (forwarded === publicHost && LOOPBACK.has(req.socket.remoteAddress ?? '')) req.headers.host = forwarded;
    next();
  };
}

/** Handlers mounted at /oauth2: the loopback host rewrite only for an http public URL (https uses `proxy`). */
export function providerMountHandlers<T>(publicUrl: string, callback: T): Array<T | ReturnType<typeof loopbackForwardedHost>> {
  return publicUrl.startsWith('https://') ? [callback] : [loopbackForwardedHost(publicUrl), callback];
}

export async function createProvider(d: ProviderConfigDeps): Promise<OidcProvider> {
  const Provider = await loadOidcProvider();
  const provider = new Provider(issuerFor(d.cfg), buildProviderConfig(d));
  if (d.cfg.publicUrl.startsWith('https://')) provider.proxy = true;
  provider.use(async (_ctx, next) => {
    await d.ttls.refresh();
    await next();
  });
  if (d.onCodeExchanged) {
    const onCodeExchanged = d.onCodeExchanged;
    // 'grant.success' is emitted by the token endpoint after the grant handler issued the tokens; the event is
    // synchronous, so it only marks the request and the middleware below awaits the callback before answering.
    const succeeded = new WeakSet<object>();
    (provider as unknown as { on(ev: string, fn: (ctx: any) => void): void }).on('grant.success', (ctx: any) => {
      if (ctx?.oidc?.params?.grant_type === 'authorization_code') succeeded.add(ctx);
    });
    provider.use(async (ctx, next) => {
      await next();
      if (!succeeded.has(ctx)) return;
      const code = ctx.oidc?.entities?.AuthorizationCode;
      const clientId: string | undefined = ctx.oidc?.client?.clientId;
      if (!code?.accountId || !clientId || code.clientId !== clientId) return;
      try {
        await onCodeExchanged({
          clientId,
          accountId: code.accountId,
          amr: Array.isArray(code.amr) ? code.amr : undefined,
          ip: ctx.ip,
          userAgent: ctx.get?.('user-agent') || undefined,
        });
      } catch {
        /* the tokens are issued; the callback logs its own failures */
      }
    });
  }
  return provider;
}

/**
 * The provider's adapter: `base` for every model except `Client`, which `findClient` serves (clients that are not
 * static provider clients; nothing comes from auth_oidc_payloads, there is no dynamic registration).
 * oidc-provider calls Client.find → adapter.find on every request for a non-static client and caches the built
 * client only by a hash of the returned metadata, so a changed row applies at once, without restart.
 */
export function withClientFinder(
  base: AdapterConstructor,
  findClient: (id: string) => Promise<AdapterPayload | undefined>,
): AdapterConstructor {
  return class ProviderAdapter extends base {
    constructor(private readonly model: string) {
      super(model);
    }

    override async find(id: string): Promise<AdapterPayload | undefined> {
      return this.model === 'Client' ? findClient(id) : super.find(id);
    }
  };
}
