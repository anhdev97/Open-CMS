import type { OAuth2Config } from '../config/schema';
import {
  ADMIN_CLIENT_ID,
  CUSTOMER_SCOPES,
  STOREFRONT_CLIENT_ID,
  STOREFRONT_MOBILE_CLIENT_ID,
  STOREFRONT_WEB_CLIENT_ID,
} from '../constants';
import { deriveKey } from '../security/crypto';

export const ADMIN_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const;

export type Realm = 'admin' | 'customer';

/**
 * Spec "Clients and realms": every per-client behaviour of the provider (interaction URL, granted scopes,
 * refresh tokens, TTLs, account lookup) is read from here instead of comparing against ADMIN_CLIENT_ID.
 */
export interface ClientSpec {
  id: string;
  realm: Realm;
  kind: 'confidential' | 'public';
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  /** Issue (rotating) refresh tokens, bound to the grant rather than to the provider browser session. */
  refreshTokens: boolean;
  /** Interaction URL path: the provider redirects to `${loginPath}?uid=<uid>`. */
  loginPath: string;
  /** Fixed scopes granted on every login (first-party clients, no consent screen). */
  scopes: readonly string[];
}

const REALMS: Record<string, Realm> = {
  [ADMIN_CLIENT_ID]: 'admin',
  [STOREFRONT_CLIENT_ID]: 'customer',
  [STOREFRONT_MOBILE_CLIENT_ID]: 'customer',
  [STOREFRONT_WEB_CLIENT_ID]: 'customer',
};

/** The account realm of a built-in client id; `undefined` for anything else (never an account realm). */
export function realmOf(clientId: string | undefined): Realm | undefined {
  return clientId !== undefined && Object.hasOwn(REALMS, clientId) ? REALMS[clientId] : undefined;
}

/** The storefront BFF's client secret: derived from OPENCLOUDCMS_SECRET (own HKDF label), never stored. */
export function storefrontClientSecret(cfg: Pick<OAuth2Config, 'secret'>): string {
  return deriveKey(cfg.secret, 'client-secret-storefront').toString('base64url');
}

/**
 * The clients of this instance. Admin always; with `storefront.enabled` the storefront BFF, the mobile
 * client (only when `storefront.mobile.redirectUris` is configured) and the web client (redirect URIs from
 * the admin-managed CORS origins, `webRedirectUris`).
 */
export function buildClients(cfg: OAuth2Config, webRedirectUris: string[]): ClientSpec[] {
  const clients: ClientSpec[] = [
    {
      id: ADMIN_CLIENT_ID,
      realm: 'admin',
      kind: 'confidential',
      redirectUris: [`${cfg.publicUrl}/api/auth/callback`],
      postLogoutRedirectUris: [`${cfg.publicUrl}/admin/login`],
      refreshTokens: true,
      loginPath: '/admin/login',
      scopes: ADMIN_SCOPES,
    },
  ];
  const sf = cfg.storefront;
  if (!sf?.enabled) return clients;
  clients.push({
    id: STOREFRONT_CLIENT_ID,
    realm: 'customer',
    kind: 'confidential',
    redirectUris: [`${cfg.publicUrl}/api/customer/auth/callback`],
    postLogoutRedirectUris: [`${cfg.publicUrl}/`],
    refreshTokens: true,
    loginPath: sf.loginPath,
    scopes: CUSTOMER_SCOPES,
  });
  if (sf.mobile?.redirectUris?.length) {
    clients.push({
      id: STOREFRONT_MOBILE_CLIENT_ID,
      realm: 'customer',
      kind: 'public',
      redirectUris: [...sf.mobile.redirectUris],
      postLogoutRedirectUris: [...sf.mobile.redirectUris],
      refreshTokens: true,
      loginPath: sf.loginPath,
      scopes: CUSTOMER_SCOPES,
    });
  }
  clients.push(webClientSpec(cfg, webRedirectUris));
  return clients;
}

export function webClientSpec(cfg: OAuth2Config, redirectUris: string[]): ClientSpec {
  return {
    id: STOREFRONT_WEB_CLIENT_ID,
    realm: 'customer',
    kind: 'public',
    redirectUris: [...redirectUris],
    postLogoutRedirectUris: [...redirectUris],
    refreshTokens: true,
    loginPath: cfg.storefront.loginPath,
    scopes: CUSTOMER_SCOPES,
  };
}

/**
 * oidc-provider client metadata of a spec. Confidential clients authenticate with client_secret_basic;
 * public ones with `none` (PKCE is required for every client by the provider config). The secret is
 * added by the caller (static clients only); stored copies never carry it.
 */
export function clientMetadata(spec: ClientSpec): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    client_id: spec.id,
    token_endpoint_auth_method: spec.kind === 'confidential' ? 'client_secret_basic' : 'none',
    redirect_uris: spec.redirectUris,
    post_logout_redirect_uris: spec.postLogoutRedirectUris,
    grant_types: spec.refreshTokens ? ['authorization_code', 'refresh_token'] : ['authorization_code'],
    response_types: ['code'],
    id_token_signed_response_alg: 'ES256',
  };
  // The admin client's metadata stays exactly as before this change.
  if (spec.realm === 'customer') meta.scope = spec.scopes.join(' ');
  // Custom-scheme redirect URIs (com.example.app:/cb) are only valid for native clients.
  if (spec.id === STOREFRONT_MOBILE_CLIENT_ID) meta.application_type = 'native';
  return meta;
}
