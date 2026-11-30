import { createHash, randomBytes } from 'node:crypto';
import { Controller, Get, HttpCode, Inject, Logger, Post, Req, Res } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { isSecureUrl, parseCookies, serializeCookie } from '../bff/cookies';
import type { OidcClient } from '../bff/oidc-client';
import type { SessionRow, SessionStore } from '../bff/session.store';
import type { OAuth2Config } from '../config/schema';
import {
  CUSTOMER_LOGIN_COOKIE, CUSTOMER_OIDC_CLIENT, CUSTOMER_SESSION_COOKIE, CUSTOMER_SESSIONS, GRANT_REVOKER, OAUTH2_CONFIG, OAUTH2_DB,
  STOREFRONT_CLIENT_ID,
} from '../constants';
import type { AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { Public } from '../guard/public.decorator';
import { deriveKey, open, seal, sha256 } from '../security/crypto';
import { assertSameOrigin } from '../security/origin';
import { sanitizeCustomerReturnTo } from '../security/return-to';
import type { GrantRevoker } from '../users/user.service';
import { AuthHookRunner } from './auth-hooks';
import { CustomerService, type Customer } from './customer.service';

const LOGIN_COOKIE_PATH = '/api/customer/auth';
const LOGIN_COOKIE_MAX_AGE = 600;

interface LoginState {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
}

/** A resolved customer BFF session (Task 10's `@CustomerAuth()` replaces the resolution). */
interface CustomerSession {
  session: SessionRow;
  customer: Customer;
}

const random = () => randomBytes(32).toString('base64url');
const first = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined;

/** Ruling R2: customer interactions finish with `amr: ['otp'] | ['pwd']`. */
const methodOf = (amr: string[] | undefined): 'otp' | 'password' => (amr?.includes('pwd') ? 'password' : 'otp');

/**
 * The site's customer BFF (spec goal 7): the same design as the admin BFF (`/api/auth`), as the confidential
 * client `opencloudcms-storefront`, with its own cookies (`oc_customer_login`, `oc_customer`) and table
 * (`auth_customer_sessions`). No token reaches the browser. Every route is `@Public()` for the admin AuthGuard;
 * `me` and `logout` resolve the customer session themselves. All routes answer 404 while the storefront is off.
 */
@Controller('api/customer/auth')
export class CustomerAuthController {
  private readonly logger = new Logger('OAuth2');
  private readonly cookieKey: Buffer;
  private readonly secure: boolean;

  constructor(
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(CUSTOMER_OIDC_CLIENT) private readonly oidc: OidcClient,
    @Inject(CUSTOMER_SESSIONS) private readonly sessions: SessionStore,
    @Inject(CustomerService) private readonly customers: CustomerService,
    @Inject(AuthHookRunner) private readonly hooks: AuthHookRunner,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GRANT_REVOKER) private readonly revoker: GrantRevoker,
  ) {
    this.cookieKey = deriveKey(cfg.secret, 'cookie');
    this.secure = isSecureUrl(cfg.publicUrl);
  }

  @Public()
  @Get('login')
  async login(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.assertEnabled();
    const st: LoginState = {
      state: random(),
      nonce: random(),
      verifier: random(),
      returnTo: sanitizeCustomerReturnTo(first(req.query.returnTo)),
    };
    const codeChallenge = createHash('sha256').update(st.verifier).digest('base64url');
    res.setHeader('Cache-Control', 'no-store');
    let url: URL;
    try {
      // prompt=login always (OidcClient): a provider session of either realm never signs the browser in silently.
      url = await this.oidc.buildLoginUrl({ state: st.state, nonce: st.nonce, codeChallenge });
    } catch (e) {
      this.fail('Customer BFF login: discovery failed', e);
      return res.redirect(302, this.loginError('login_failed'));
    }
    res.append(
      'Set-Cookie',
      serializeCookie(CUSTOMER_LOGIN_COOKIE, seal(this.cookieKey, JSON.stringify(st)), {
        path: LOGIN_COOKIE_PATH,
        maxAge: LOGIN_COOKIE_MAX_AGE,
        secure: this.secure,
      }),
    );
    res.redirect(302, url.toString());
  }

  @Public()
  @Get('callback')
  async callback(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.assertEnabled();
    res.setHeader('Cache-Control', 'no-store');
    // oc_customer_login is single-use whatever the outcome.
    res.append(
      'Set-Cookie',
      serializeCookie(CUSTOMER_LOGIN_COOKIE, '', { path: LOGIN_COOKIE_PATH, maxAge: 0, secure: this.secure }),
    );

    const st = this.readLoginState(parseCookies(req.headers.cookie)[CUSTOMER_LOGIN_COOKIE]);
    if (!st || first(req.query.state) !== st.state) return res.redirect(302, this.loginError('invalid_state'));

    const providerError = first(req.query.error);
    if (providerError !== undefined) {
      return res.redirect(302, this.loginError(/^[a-z_]+$/.test(providerError) ? providerError : 'login_failed'));
    }

    // Rebuild the public callback URL rather than trusting Host (see the admin BFF).
    const currentUrl = new URL(this.oidc.redirectUri);
    currentUrl.search = new URL(req.originalUrl ?? req.url, 'http://internal').search;

    let tokens;
    try {
      tokens = await this.oidc.exchange(currentUrl, { verifier: st.verifier, state: st.state, nonce: st.nonce });
    } catch (e) {
      this.fail('Customer BFF code exchange failed', e);
      return res.redirect(302, this.loginError('login_failed'));
    }

    const ip = req.ip;
    const userAgent = first(req.headers['user-agent']);
    let customer: Customer | undefined;
    let sessionCookie: string;
    try {
      customer = await this.customers.findById(tokens.sub!);
      // Disabled between the interaction and the callback: no session.
      if (!customer || customer.status !== 'active') {
        if (tokens.refreshToken) await this.oidc.revoke(tokens.refreshToken).catch(() => {});
        await this.revoker.destroyProviderSessions(tokens.sub!);
        return res.redirect(302, this.loginError('account_disabled'));
      }
      const { cookieValue } = await this.sessions.create(customer.id, tokens, { ip, userAgent });
      sessionCookie = serializeCookie(CUSTOMER_SESSION_COOKIE, cookieValue, {
        path: '/',
        maxAge: this.cfg.storefront.ttl.sessionAbsolute,
        secure: this.secure,
      });
    } catch (e) {
      this.fail('Customer BFF session creation failed', e);
      return res.redirect(302, this.loginError('login_failed'));
    }
    // Fires here, once per site sign-in (the interaction itself does not fire it).
    await this.hooks.after('afterSignIn', customer, {
      db: this.db,
      ip,
      userAgent,
      method: methodOf(tokens.amr),
      clientId: STOREFRONT_CLIENT_ID,
    });
    res.append('Set-Cookie', sessionCookie);
    res.redirect(302, st.returnTo);
  }

  @Public()
  @Get('me')
  async me(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Pick<Customer, 'id' | 'name' | 'identifiers'>> {
    this.assertEnabled();
    res.setHeader('Cache-Control', 'no-store');
    const { customer } = await this.resolveSession(req, res);
    return { id: customer.id, name: customer.name, identifiers: customer.identifiers };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ redirectTo: string }> {
    this.assertEnabled();
    res.setHeader('Cache-Control', 'no-store');
    // Cookie-authenticated write: Origin first, before touching the session (the admin guard does not run here).
    assertSameOrigin(first(req.headers.origin), this.cfg.publicUrl);
    const { session, customer } = await this.resolveSession(req, res);
    if (session.refreshToken) {
      try {
        await this.oidc.revoke(session.refreshToken);
      } catch (e) {
        this.fail('Customer refresh token revocation failed', e);
      }
    }
    await this.sessions.delete(session.idHash);
    // Provider sessions are keyed by account id; a customer id never equals an admin user id (separate tables, uuids).
    await this.revoker.destroyProviderSessions(customer.id);
    this.clearCookie(res);
    const ip = req.ip;
    const userAgent = first(req.headers['user-agent']);
    await this.audit.record({ type: 'customer.logout', ip, userAgent, meta: { customerId: customer.id } });
    await this.hooks.after('afterSignOut', customer, { db: this.db, ip, userAgent, clientId: STOREFRONT_CLIENT_ID });
    return { redirectTo: '/' };
  }

  /**
   * The customer behind `oc_customer`, or 401 `unauthenticated` (clearing the cookie). An expired session, or
   * one whose customer is gone or disabled, is deleted together with the customer's provider sessions.
   * Task 10 replaces this with `@CustomerAuth()` (which adds access-token refresh).
   */
  private async resolveSession(req: Request, res: Response): Promise<CustomerSession> {
    const unauthenticated = (): AuthError => {
      this.clearCookie(res);
      return new AuthError('unauthenticated', 401, 'Authentication required');
    };
    const cookie = parseCookies(req.headers.cookie)[CUSTOMER_SESSION_COOKIE];
    if (!cookie) throw unauthenticated();
    const idHash = sha256(cookie);
    let session: SessionRow | undefined;
    try {
      session = await this.sessions.get(cookie);
    } catch (e) {
      this.fail('Customer session row unreadable; deleting it', e);
      await this.sessions.delete(idHash);
      throw unauthenticated();
    }
    if (!session) throw unauthenticated();
    const end = async (): Promise<AuthError> => {
      await this.sessions.delete(idHash);
      await this.revoker.destroyProviderSessions(session.userId);
      return unauthenticated();
    };
    const now = Date.now();
    if (session.idleExpiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) throw await end();
    const customer = await this.customers.findById(session.userId);
    if (!customer || customer.status !== 'active') throw await end();
    await this.sessions.touch(idHash);
    return { session, customer };
  }

  private assertEnabled(): void {
    if (!this.cfg.storefront.enabled) throw new AuthError('not_found', 404, 'Not found');
  }

  private clearCookie(res: Response): void {
    res.append('Set-Cookie', serializeCookie(CUSTOMER_SESSION_COOKIE, '', { path: '/', maxAge: 0, secure: this.secure }));
  }

  private loginError(code: string): string {
    return `${this.cfg.storefront.loginPath}?error=${code}`;
  }

  /** Error name only: messages may echo request data or token-endpoint answers. */
  private fail(what: string, e: unknown): void {
    this.logger.warn(`${what}: ${(e as Error)?.name ?? 'Error'}`);
  }

  private readLoginState(sealed: string | undefined): LoginState | undefined {
    if (!sealed) return undefined;
    try {
      const v = JSON.parse(open(this.cookieKey, sealed)) as Partial<LoginState>;
      if (typeof v.state !== 'string' || typeof v.nonce !== 'string' || typeof v.verifier !== 'string') return undefined;
      return { state: v.state, nonce: v.nonce, verifier: v.verifier, returnTo: sanitizeCustomerReturnTo(v.returnTo) };
    } catch {
      return undefined;
    }
  }
}
