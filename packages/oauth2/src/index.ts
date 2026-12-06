export * from './constants';
export * from './errors';
export * from './config/schema';
export * from './settings/settings.provider';
export * from './db/types';
export { oauth2CoreMigrations } from './db/migrations';

import './register-migrations';
export * from './guard/public.decorator';
export * from './guard/current-user.decorator';
export * from './permissions';
export * from './guard/auth.guard';
export * from './guard/session-auth.service';
export { CustomerAuth, CurrentCustomer, CUSTOMER_AUTH_KEY, type RequestCustomer } from './guard/customer-auth.decorator';
export { CustomerAuthenticator, type CustomerRequest, type RequestCustomerAuth } from './guard/customer-authenticator';
export { ApiKeyAuth, CurrentApiKey, API_KEY_AUTH_KEY, type RequestApiKey } from './guard/api-key-auth.decorator';
export { ApiKeyAuthenticator, type ApiKeyRequest } from './guard/api-key-authenticator';
export * from './setup/bootstrap.service';
export * from './setup/setup-state';
export * from './setup/setup.controller';
export * from './audit/audit.service';
export * from './users/user.service';
export * from './api-keys/api-key.service';
export { generateApiKey, parseApiKey, hashSecret } from './api-keys/token';
export { ApiKeysController, AdminApiKeysController, AdminUserApiKeysController, type ApiKeyView } from './api-keys/api-keys.controller';
export * from './groups/groups.service';
export * from './security/password';
export * from './security/rate-limiter';
export { createKyselyAdapter } from './provider/kysely.adapter';
export type { Adapter, AdapterPayload, AdapterConstructor } from './provider/kysely.adapter';
export { ensureSigningKey, type JWK } from './provider/signing-keys';
export {
  ADMIN_SCOPES, adminClientSecret, adminClientMetadata, upsertAdminClient, issuerFor, type OidcProvider,
} from './provider/provider.factory';
export {
  buildClients, realmOf, storefrontClientSecret, type ClientSpec, type Realm,
} from './clients/clients';
export * from './provider/provider.service';
export * from './oauth2.module';
export * from './interaction/interaction.service';
export * from './interaction/interaction.controller';
export * from './bff/cookies';
export { OidcClient, type TokenSet } from './bff/oidc-client';
export * from './bff/session.store';
export * from './bff/auth.controller';
export * from './idp/identity-provider';
export { OidcIdentityProvider } from './idp/oidc.identity-provider';
export * from './idp/identity-linker';
export * from './idp/idp.controller';
export * from './maintenance/cleanup.service';
export { defineAuthHooks, AuthHookError, AuthHookRunner, type AuthHooks, type AuthHookContext, type SignUpInput } from './customers/auth-hooks';
export { CustomerService, type Customer } from './customers/customer.service';
export { CustomerSessionsRevoker } from './customers/customer-sessions.revoker';
export type { IdentifierKind } from './customers/identifier';
export * from './otp/otp.types';
export { OtpService } from './otp/otp.service';
export { assertOtpProductionReady } from './otp/otp-guard';
export { StorefrontBootCheck } from './otp/storefront-boot-check';
export {
  CorsOriginsService, normalizeOrigin, CORS_CACHE_MS,
  type CorsOrigin, type CorsOriginInput, type CorsOriginPatch, type CorsScope,
} from './cors/cors-origins.service';
export { CorsOriginsController } from './cors/cors-origins.controller';
export {
  customerCorsMiddleware, CustomerCorsMiddleware, CUSTOMER_CORS_METHODS, CORS_ALLOWED_HEADERS,
} from './cors/customer-cors.middleware';
