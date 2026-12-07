import { Global, Module, RequestMethod, type DynamicModule, type InjectionToken, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ApiKeyService } from './api-keys/api-key.service';
import { AdminApiKeysController, AdminUserApiKeysController, ApiKeysController } from './api-keys/api-keys.controller';
import { AuditService } from './audit/audit.service';
import { AuthController } from './bff/auth.controller';
import { OidcClient, STOREFRONT_OIDC_CLIENT } from './bff/oidc-client';
import { ADMIN_SESSION_TABLE, CUSTOMER_SESSION_TABLE, SessionStore } from './bff/session.store';
import { CustomerAccountController, CustomerPasswordResetController } from './customers/account.controller';
import { CorsOriginsController } from './cors/cors-origins.controller';
import { CorsOriginsService } from './cors/cors-origins.service';
import { CustomerCorsMiddleware } from './cors/customer-cors.middleware';
import { CustomerAuthController } from './customers/customer-auth.controller';
import { CustomersAdminController } from './customers/customers-admin.controller';
import { CustomerSessionsRevoker } from './customers/customer-sessions.revoker';
import { loadConfig, type AuthFileConfig, type OAuth2Config } from './config/schema';
import type { AuthTables } from './db/types';
import { ApiExceptionFilter, AuthExceptionFilter } from './errors';
import { GroupsController, PermissionsController } from './groups/groups.controller';
import { GroupsService } from './groups/groups.service';
import { AuthHookRunner, type AuthHooks } from './customers/auth-hooks';
import { CustomerService } from './customers/customer.service';
import { CustomerAuthMethodsController, CustomerAuthSettingsController } from './customers/sign-in-settings.controller';
import { SignInSettingsService } from './customers/sign-in-settings.service';
import { AuthGuard } from './guard/auth.guard';
import { SessionAuthenticator } from './guard/session-auth.service';
import { CustomerAuthenticator } from './guard/customer-authenticator';
import { ApiKeyAuthenticator } from './guard/api-key-authenticator';
import { CleanupService } from './maintenance/cleanup.service';
import {
  ADMIN_SESSIONS, CUSTOMER_OIDC_CLIENT, CUSTOMER_SESSIONS,
  AUTH_HOOKS, AUTH_SETTINGS, CORS_CONFIG_ORIGINS, OAUTH2_ENV, CORE_READY, PUBLIC_PATH_PREFIXES, GRANT_REVOKER, OAUTH2_CONFIG, OAUTH2_DB, RATE_LIMITER, type CoreReady,
} from './constants';
import { IdentityLinker } from './idp/identity-linker';
import { IDENTITY_PROVIDERS } from './idp/identity-provider';
import { IdpController } from './idp/idp.controller';
import { OidcIdentityProvider } from './idp/oidc.identity-provider';
import { CustomerInteractionController } from './interaction/customer-interaction.controller';
import { InteractionController } from './interaction/interaction.controller';
import { InteractionService } from './interaction/interaction.service';
import { ProviderService } from './provider/provider.service';
import { OtpService } from './otp/otp.service';
import { StorefrontBootCheck } from './otp/storefront-boot-check';
import { OTP_OPTIONS, ConsoleOtpSender, RandomOtpGenerator, type OtpOptions } from './otp/otp.types';
import { PasswordService } from './security/password';
import { InMemoryRateLimiter } from './security/rate-limiter';
import { ConfigAuthSettingsProvider, type AuthSettingsProvider } from './settings/settings.provider';
import { BootstrapService } from './setup/bootstrap.service';
import { SetupController } from './setup/setup.controller';
import { SetupState } from './setup/setup-state';
import { PasswordController } from './users/password.controller';
import { UserService } from './users/user.service';
import { UsersController } from './users/users.controller';

export interface OAuth2ModuleOptions {
  /** DI token under which the app provides its Kysely instance (e.g. OPENCLOUDCMS_DB). */
  dbToken: InjectionToken;
  /** Non-secret `auth` section of opencloudcms.config.ts. */
  auth?: Partial<AuthFileConfig>;
  /** Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** `/api` path prefixes served without a session (published-content delivery API). Default `['/api/content/']`. */
  publicPathPrefixes?: string[];
  /**
   * Token of a provider whose value is a `CoreReady` holder; ProviderService awaits `wait()` in onModuleInit
   * before touching the database (rejecting aborts startup). Default: ready immediately.
   */
  coreReady?: InjectionToken;
  /** Customer sign-up / sign-in lifecycle hooks (see `defineAuthHooks`). Default none. */
  authHooks?: AuthHooks[];
  /**
   * OTP generator and senders. Default: `RandomOtpGenerator`, and outside production a `ConsoleOtpSender` per channel;
   * in production there is no default sender.
   */
  otp?: OtpOptions;
  /** Origins from code config (core's `cors.origins`): allowed for the Content API, shown read-only in the admin. */
  configOrigins?: string[];
}

/** Paths whose CORS is the customer scope of the admin-managed origins (spec goal 14). */
export const CUSTOMER_CORS_ROUTES = [
  { path: 'oauth2/token', method: RequestMethod.ALL },
  { path: 'oauth2/token/revocation', method: RequestMethod.ALL },
  { path: 'oauth2/me', method: RequestMethod.ALL },
  { path: 'api/customer/*path', method: RequestMethod.ALL },
];

@Global()
@Module({})
export class OAuth2Module implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CustomerCorsMiddleware).forRoutes(...CUSTOMER_CORS_ROUTES);
  }

  static forRoot(opts: OAuth2ModuleOptions): DynamicModule {
    return {
      module: OAuth2Module,
      global: true,
      controllers: [
        SetupController, InteractionController, CustomerInteractionController, IdpController, AuthController, UsersController, PasswordController,
        GroupsController, PermissionsController, CustomerAuthSettingsController, CustomerAuthMethodsController,
        CustomerAuthController, CustomerAccountController, CustomerPasswordResetController, CustomersAdminController,
        CorsOriginsController, ApiKeysController, AdminApiKeysController, AdminUserApiKeysController,
      ],
      providers: [
        { provide: OAUTH2_DB, useExisting: opts.dbToken },
        // Throws ConfigError on a missing/short secret or missing public URL → app refuses to start.
        { provide: OAUTH2_CONFIG, useFactory: () => loadConfig(opts.env ?? process.env, opts.auth) },
        {
          provide: AUTH_SETTINGS,
          useFactory: (cfg: OAuth2Config) => new ConfigAuthSettingsProvider(cfg),
          inject: [OAUTH2_CONFIG],
        },
        { provide: PUBLIC_PATH_PREFIXES, useValue: (opts.publicPathPrefixes ?? ['/api/content/']).map((p) => p.toLowerCase()) },
        opts.coreReady
          ? { provide: CORE_READY, useExisting: opts.coreReady }
          : { provide: CORE_READY, useValue: { wait: () => Promise.resolve() } satisfies CoreReady },
        CleanupService,
        { provide: RATE_LIMITER, useFactory: () => new InMemoryRateLimiter() },
        {
          provide: PasswordService,
          useFactory: (cfg: OAuth2Config) => new PasswordService({ minLength: cfg.password.minLength }),
          inject: [OAUTH2_CONFIG],
        },
        AuditService,
        { provide: AUTH_HOOKS, useValue: opts.authHooks ?? [] },
        AuthHookRunner,
        { provide: OAUTH2_ENV, useValue: opts.env ?? process.env },
        { provide: CORS_CONFIG_ORIGINS, useValue: opts.configOrigins ?? [] },
        CustomerService,
        SignInSettingsService,
        {
          provide: OTP_OPTIONS,
          useFactory: (): OtpOptions => {
            const production = (opts.env ?? process.env).NODE_ENV === 'production';
            return {
              generator: opts.otp?.generator ?? new RandomOtpGenerator(),
              senders: opts.otp?.senders ?? (production ? {} : { sms: new ConsoleOtpSender(), email: new ConsoleOtpSender() }),
            };
          },
        },
        OtpService,
        StorefrontBootCheck,
        ApiKeyService,
        UserService,
        GroupsService,
        { provide: GRANT_REVOKER, useExisting: ProviderService },
        SetupState,
        {
          provide: BootstrapService,
          useFactory: (cfg: OAuth2Config, users: UserService, pw: PasswordService, audit: AuditService) =>
            new BootstrapService(cfg, users, pw, audit),
          inject: [OAUTH2_CONFIG, UserService, PasswordService, AuditService],
        },
        ProviderService,
        InteractionService,
        CorsOriginsService,
        // Admin BFF client and sessions keep their class tokens; the site's customer BFF has its own.
        { provide: OidcClient, useFactory: (cfg: OAuth2Config) => new OidcClient(cfg), inject: [OAUTH2_CONFIG] },
        {
          provide: CUSTOMER_OIDC_CLIENT,
          useFactory: (cfg: OAuth2Config) => new OidcClient(cfg, STOREFRONT_OIDC_CLIENT),
          inject: [OAUTH2_CONFIG],
        },
        {
          provide: SessionStore,
          useFactory: (db: Kysely<AuthTables>, cfg: OAuth2Config, settings: AuthSettingsProvider) =>
            new SessionStore(db, cfg, settings, ADMIN_SESSION_TABLE),
          inject: [OAUTH2_DB, OAUTH2_CONFIG, AUTH_SETTINGS],
        },
        { provide: ADMIN_SESSIONS, useExisting: SessionStore },
        {
          provide: CUSTOMER_SESSIONS,
          useFactory: (db: Kysely<AuthTables>, cfg: OAuth2Config) =>
            new SessionStore(db, cfg, { getTtls: async () => cfg.storefront.ttl }, CUSTOMER_SESSION_TABLE),
          inject: [OAUTH2_DB, OAUTH2_CONFIG],
        },
        SessionAuthenticator,
        CustomerAuthenticator,
        ApiKeyAuthenticator,
        CustomerSessionsRevoker,
        // Spec §6.4: only IdPs that are configured; today the single generic OIDC one.
        {
          provide: IDENTITY_PROVIDERS,
          useFactory: (cfg: OAuth2Config) => (cfg.idp.oidc ? [new OidcIdentityProvider(cfg.idp.oidc, cfg)] : []),
          inject: [OAUTH2_CONFIG],
        },
        IdentityLinker,
        // Spec §6.5: every /api/** route is protected unless @Public(); §8 error JSON everywhere.
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ApiExceptionFilter },
        { provide: APP_FILTER, useClass: AuthExceptionFilter },
      ],
      exports: [
        OAUTH2_DB,
        OAUTH2_CONFIG,
        AUTH_SETTINGS,
        RATE_LIMITER,
        GRANT_REVOKER,
        PasswordService,
        AuditService,
        ApiKeyService,
        UserService,
        CustomerService,
        CustomerSessionsRevoker,
        SignInSettingsService,
        OtpService,
        OTP_OPTIONS,
        AuthHookRunner,
        AUTH_HOOKS,
        GroupsService,
        SetupState,
        BootstrapService,
        ProviderService,
        InteractionService,
        CorsOriginsService,
        // Admin BFF client and sessions keep their class tokens; the site's customer BFF has its own.
        { provide: OidcClient, useFactory: (cfg: OAuth2Config) => new OidcClient(cfg), inject: [OAUTH2_CONFIG] },
        {
          provide: CUSTOMER_OIDC_CLIENT,
          useFactory: (cfg: OAuth2Config) => new OidcClient(cfg, STOREFRONT_OIDC_CLIENT),
          inject: [OAUTH2_CONFIG],
        },
        {
          provide: SessionStore,
          useFactory: (db: Kysely<AuthTables>, cfg: OAuth2Config, settings: AuthSettingsProvider) =>
            new SessionStore(db, cfg, settings, ADMIN_SESSION_TABLE),
          inject: [OAUTH2_DB, OAUTH2_CONFIG, AUTH_SETTINGS],
        },
        { provide: ADMIN_SESSIONS, useExisting: SessionStore },
        {
          provide: CUSTOMER_SESSIONS,
          useFactory: (db: Kysely<AuthTables>, cfg: OAuth2Config) =>
            new SessionStore(db, cfg, { getTtls: async () => cfg.storefront.ttl }, CUSTOMER_SESSION_TABLE),
          inject: [OAUTH2_DB, OAUTH2_CONFIG],
        },
        SessionAuthenticator,
        CustomerAuthenticator,
        ApiKeyAuthenticator,
        IDENTITY_PROVIDERS,
        IdentityLinker,
      ],
    };
  }
}
