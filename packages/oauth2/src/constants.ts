export const OAUTH2_DB = Symbol('OAUTH2_DB');
export const AUTH_SETTINGS = Symbol('AUTH_SETTINGS');
export const AUTH_SETUP_LOCK = 0x0c_a0_5e_70;
export const ADMIN_CLIENT_ID = 'opencloudcms-admin';
/** Confidential client of the site's own customer BFF (`/api/customer/auth/*`). */
export const STOREFRONT_CLIENT_ID = 'opencloudcms-storefront';
/** Public (PKCE) client of native apps; redirect URIs from `auth.storefront.mobile.redirectUris`. */
export const STOREFRONT_MOBILE_CLIENT_ID = 'opencloudcms-storefront-mobile';
/** Public (PKCE) client of browser storefronts on other origins; redirect URIs managed in the admin (CORS). */
export const STOREFRONT_WEB_CLIENT_ID = 'opencloudcms-storefront-web';
/** Scopes every customer-realm client is granted (no consent screen: all clients are first-party). */
export const CUSTOMER_SCOPES = ['openid', 'profile', 'email', 'phone', 'offline_access'] as const;
export const SESSION_COOKIE = 'oc_session';
export const LOGIN_COOKIE = 'oc_login';
export const IDP_COOKIE = 'oc_idp';
/** The site's customer BFF session cookie (httpOnly, `path=/`). */
export const CUSTOMER_SESSION_COOKIE = 'oc_customer';
/** Sealed PKCE/state of a customer BFF login (path `/api/customer/auth`, 600 s). */
export const CUSTOMER_LOGIN_COOKIE = 'oc_customer_login';
/** The admin SessionStore (also under its class token `SessionStore`). */
export const ADMIN_SESSIONS = Symbol('ADMIN_SESSIONS');
/** SessionStore over `auth_customer_sessions` (customer TTLs from `storefront.ttl`). */
export const CUSTOMER_SESSIONS = Symbol('CUSTOMER_SESSIONS');
/** OidcClient of the site's customer BFF (`opencloudcms-storefront`); the admin one keeps the class token `OidcClient`. */
export const CUSTOMER_OIDC_CLIENT = Symbol('CUSTOMER_OIDC_CLIENT');
export const RATE_LIMITER = Symbol('RATE_LIMITER');
export const GRANT_REVOKER = Symbol('GRANT_REVOKER');
export const OAUTH2_CONFIG = Symbol('OAUTH2_CONFIG');

/** Lower-cased `/api/...` prefixes the AuthGuard lets through without a session (R17). */
export const PUBLIC_PATH_PREFIXES = Symbol('OAUTH2_PUBLIC_PATH_PREFIXES');

/** Resolves once the host (e.g. @opencloudcms/core) is ready for the provider to touch the database; rejects to abort startup. */
export const CORE_READY = Symbol('CORE_READY');

/**
 * What CORE_READY resolves to. A holder object (not a promise) so Nest does not await it during provider
 * instantiation: the host settles `wait()` later, from its own onModuleInit.
 */
export interface CoreReady {
  wait(): Promise<void>;
}

/** DI token for the project's `AuthHooks[]` (customer sign-up / sign-in lifecycle hooks). */
export const AUTH_HOOKS = Symbol('AUTH_HOOKS');

/** DI token for the process environment the module was configured with (defaults to `process.env`). */
export const OAUTH2_ENV = Symbol('OAUTH2_ENV');
/** Code-config CORS origins (core's `cors.origins`, raw): content scope, read-only in the admin. */
export const CORS_CONFIG_ORIGINS = Symbol('CORS_CONFIG_ORIGINS');
