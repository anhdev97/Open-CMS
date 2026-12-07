import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import type { OAuth2Config } from '../config/schema';
import { OAUTH2_CONFIG, PUBLIC_PATH_PREFIXES } from '../constants';
import { AuthError } from '../errors';
import { assertSameOrigin } from '../security/origin';
import { SetupState } from '../setup/setup-state';
import { REQUIRED_PERMISSIONS_KEY, type RequestUser } from './current-user.decorator';
import type { Permission } from '../permissions';
import { IS_PUBLIC_KEY } from './public.decorator';
import { API_KEY_AUTH_KEY } from './api-key-auth.decorator';
import { ApiKeyAuthenticator } from './api-key-authenticator';
import { CUSTOMER_AUTH_KEY } from './customer-auth.decorator';
import { CustomerAuthenticator } from './customer-authenticator';
import { SessionAuthenticator, type AuthenticatedRequest } from './session-auth.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Scope is decided from the matched route pattern (set by Express before guards run), lower-cased:
 * Express routes case-insensitively, so `/API/x` reaches an `api/x` handler and must be guarded too.
 */
const scopePath = (req: AuthenticatedRequest): string => {
  const route = (req as { route?: { path?: unknown } }).route?.path;
  return (typeof route === 'string' ? route : req.path ?? '').toLowerCase();
};

/**
 * Global guard (APP_GUARD) for `/api/**` (spec §6.5). Routes outside `/api` (host app, `/admin`, `/oauth2`
 * Nest routes) pass untouched; `@Public()` handlers pass.
 *
 * `@CustomerAuth()` routes (any path, checked first) are authenticated by the customer realm only, through
 * CustomerAuthenticator (cookie or bearer; Origin check for cookie writes only). Every other route keeps the admin
 * behaviour, which a customer cookie or bearer token never satisfies.
 *
 * `@ApiKeyAuth()` routes (any path) are authenticated by a personal API key only, through ApiKeyAuthenticator: a
 * present `Origin` must be the public URL's (DNS-rebinding guard), an absent one is fine; `@RequirePermission` is
 * checked against the key-narrowed permissions. No other route ever reads `Authorization: Bearer occ_…`.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(PUBLIC_PATH_PREFIXES) private readonly publicPrefixes: string[],
    @Inject(SetupState) private readonly setup: SetupState,
    @Inject(SessionAuthenticator) private readonly auth: SessionAuthenticator,
    @Inject(CustomerAuthenticator) private readonly customerAuth: CustomerAuthenticator,
    @Inject(ApiKeyAuthenticator) private readonly apiKeyAuth: ApiKeyAuthenticator,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const mode = this.modeOf(ctx);
    if (mode === 'customer') {
      await this.customerAuth.authenticate(req, ctx.switchToHttp().getResponse<Response>());
      return true;
    }
    if (mode === 'apiKey') {
      const origin = req.headers.origin;
      const o = Array.isArray(origin) ? origin[0] : origin;
      if (o !== undefined) assertSameOrigin(o, this.cfg.publicUrl);
      const user = await this.apiKeyAuth.authenticate(req);
      this.checkPermissions(user, ctx);
      return true;
    }

    const path = scopePath(req);
    if (path !== '/api' && !path.startsWith('/api/')) return true;
    if (this.publicPrefixes.some((p) => path.startsWith(p))) return true;
    if (mode === 'public') return true;

    if (await this.setup.isRequired()) throw new AuthError('setup_required', 409, 'Setup is required');

    // Step 1: Origin on writes, before touching the session.
    if (!SAFE_METHODS.has(req.method.toUpperCase())) {
      const origin = req.headers.origin;
      assertSameOrigin(Array.isArray(origin) ? origin[0] : origin, this.cfg.publicUrl);
    }

    const user = await this.auth.authenticate(req, ctx.switchToHttp().getResponse<Response>());
    this.checkPermissions(user, ctx);
    return true;
  }

  private checkPermissions(user: RequestUser, ctx: ExecutionContext): void {
    // Class and method requirements merge (the method adds to the class); de-duplicated, order kept.
    const perms = new Set(this.reflector.getAllAndMerge<Permission[]>(REQUIRED_PERMISSIONS_KEY, [ctx.getHandler(), ctx.getClass()]) ?? []);
    for (const p of perms) {
      if (!user.permissions.includes(p)) throw new AuthError('forbidden', 403, `Missing permission: ${p}`);
    }
  }

  /**
   * The handler's own `@Public()` / `@CustomerAuth()` / `@ApiKeyAuth()` wins over the class's; on the same level
   * `@CustomerAuth()`, then `@ApiKeyAuth()`, win over `@Public()` (the stricter reading). None → the admin path.
   */
  private modeOf(ctx: ExecutionContext): 'public' | 'customer' | 'apiKey' | 'admin' {
    for (const target of [ctx.getHandler(), ctx.getClass()]) {
      if (this.reflector.get<boolean>(CUSTOMER_AUTH_KEY, target)) return 'customer';
      if (this.reflector.get<boolean>(API_KEY_AUTH_KEY, target)) return 'apiKey';
      if (this.reflector.get<boolean>(IS_PUBLIC_KEY, target)) return 'public';
    }
    return 'admin';
  }
}
