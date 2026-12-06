import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { isSecureUrl, parseCookies, serializeCookie } from '../bff/cookies';
import type { OidcClient } from '../bff/oidc-client';
import { SessionRefresher } from '../bff/session-refresher';
import type { SessionRow, SessionStore } from '../bff/session.store';
import { realmOf } from '../clients/clients';
import type { OAuth2Config } from '../config/schema';
import {
  CUSTOMER_OIDC_CLIENT, CUSTOMER_SESSION_COOKIE, CUSTOMER_SESSIONS, GRANT_REVOKER, OAUTH2_CONFIG, STOREFRONT_CLIENT_ID,
} from '../constants';
import { CustomerService, type Customer } from '../customers/customer.service';
import { AuthError } from '../errors';
import { ProviderService } from '../provider/provider.service';
import { sha256 } from '../security/crypto';
import { assertSameOrigin } from '../security/origin';
import type { GrantRevoker } from '../users/user.service';
import type { RequestCustomer } from './customer-auth.decorator';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** What authenticated the request, attached as `request.customerAuth` next to `request.customer`. */
export type RequestCustomerAuth =
  | { via: 'cookie'; idHash: string }
  | { via: 'bearer'; grantId: string; clientId: string };

export type CustomerRequest = Request & { customer?: RequestCustomer; customerAuth?: RequestCustomerAuth };

const first = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined;

/**
 * `Authorization: Bearer <token>` → the token ('' for an empty one); undefined when there is no Bearer header.
 * A request with a Bearer header is authenticated by it alone (never falls back to the cookie).
 */
function bearerOf(req: Request): string | undefined {
  const h = first(req.headers.authorization);
  if (!h) return undefined;
  const m = /^Bearer(?:\s+(.*))?$/i.exec(h.trim());
  return m ? (m[1] ?? '').trim() : undefined;
}

export function toRequestCustomer(c: Customer, via: RequestCustomer['via'], clientId: string): RequestCustomer {
  return {
    id: c.id,
    name: c.name,
    identifiers: c.identifiers.map((i) => ({ id: i.id, kind: i.kind, value: i.value, verified: i.verified })),
    via,
    clientId,
  };
}

/**
 * Customer-realm authentication (spec "Guards", goals 8–9), used by AuthGuard for `@CustomerAuth()` routes:
 *
 * - **Bearer**: an opaque access token looked up with `provider.AccessToken.find`; it must be valid (unexpired),
 *   issued to a customer-realm client, not sender-constrained, its Grant must still exist for the same account and
 *   client, and the customer must be active (a disabled customer's grant is revoked). Not CSRF-able: no Origin check.
 * - **Cookie** (`oc_customer`, the site's BFF session): Origin check on writes before the session is read; the same
 *   idle/absolute expiry and access-token refresh as the admin path. A session that ends (expired, customer gone or
 *   disabled, refresh failed) is deleted together with the customer's provider sessions.
 *
 * Every 401 is `unauthenticated` (the cookie path also clears `oc_customer`). With the storefront disabled the
 * customer realm does not exist: `404 not_found`. Sets `req.customer` / `req.customerAuth`; never `req.user`.
 */
@Injectable()
export class CustomerAuthenticator {
  private readonly logger = new Logger('OAuth2');
  private readonly secure: boolean;
  private readonly refresher: SessionRefresher;

  constructor(
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(CUSTOMER_SESSIONS) private readonly sessions: SessionStore,
    @Inject(CUSTOMER_OIDC_CLIENT) oidc: OidcClient,
    @Inject(CustomerService) private readonly customers: CustomerService,
    @Inject(ProviderService) private readonly providers: ProviderService,
    @Inject(GRANT_REVOKER) private readonly revoker: GrantRevoker,
  ) {
    this.secure = isSecureUrl(cfg.publicUrl);
    this.refresher = new SessionRefresher(sessions, oidc);
  }

  async authenticate(req: Request, res: Response): Promise<RequestCustomer> {
    if (!this.cfg.storefront.enabled) throw new AuthError('not_found', 404, 'Not found');
    const r = req as CustomerRequest;
    const token = bearerOf(req);
    const { customer, auth } = token !== undefined ? await this.fromBearer(token, res) : await this.fromCookie(req, res);
    r.customer = customer;
    r.customerAuth = auth;
    return customer;
  }

  /**
   * For routes where a customer is optional: undefined when the request carries no usable customer credential
   * (none, unknown, expired, disabled customer, storefront off). A cookie write from a foreign Origin still
   * answers 403; other errors propagate.
   */
  async tryAuthenticate(req: Request, res: Response): Promise<RequestCustomer | undefined> {
    try {
      return await this.authenticate(req, res);
    } catch (e) {
      if (e instanceof AuthError && (e.status === 401 || e.code === 'not_found')) return undefined;
      throw e;
    }
  }

  clearCookie(res: Response): void {
    res.append('Set-Cookie', serializeCookie(CUSTOMER_SESSION_COOKIE, '', { path: '/', maxAge: 0, secure: this.secure }));
  }

  private async fromBearer(token: string, res: Response): Promise<{ customer: RequestCustomer; auth: RequestCustomerAuth }> {
    const unauthenticated = (): AuthError => {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      return new AuthError('unauthenticated', 401, 'Authentication required');
    };
    if (!token) throw unauthenticated();
    const provider = this.providers.provider;
    let at: any;
    try {
      at = await provider.AccessToken.find(token);
    } catch (e) {
      this.warn('Access token lookup failed', e);
      throw unauthenticated();
    }
    if (!at || !at.isValid || at.isExpired) throw unauthenticated();
    const clientId: unknown = at.clientId;
    if (typeof clientId !== 'string' || realmOf(clientId) !== 'customer') throw unauthenticated();
    // DPoP/mTLS-bound tokens need their proof; none is accepted here.
    if (typeof at.isSenderConstrained === 'function' && at.isSenderConstrained()) throw unauthenticated();
    if (typeof at.accountId !== 'string' || typeof at.grantId !== 'string') throw unauthenticated();
    // A revoked grant (logout, admin revoke) ends its access tokens at once.
    const grant = await provider.Grant.find(at.grantId);
    if (!grant || grant.accountId !== at.accountId || grant.clientId !== clientId) throw unauthenticated();

    const customer = await this.customers.findById(at.accountId);
    if (!customer || customer.status !== 'active') {
      // Signed out: the grant (refresh token included) does not survive the account being disabled.
      await this.providers.revokeGrant(at.grantId).catch((e) => this.warn('Grant revocation failed', e));
      throw unauthenticated();
    }
    return {
      customer: toRequestCustomer(customer, 'bearer', clientId),
      auth: { via: 'bearer', grantId: at.grantId, clientId },
    };
  }

  private async fromCookie(req: Request, res: Response): Promise<{ customer: RequestCustomer; auth: RequestCustomerAuth }> {
    const unauthenticated = (): AuthError => {
      this.clearCookie(res);
      return new AuthError('unauthenticated', 401, 'Authentication required');
    };
    const cookie = parseCookies(req.headers.cookie)[CUSTOMER_SESSION_COOKIE];
    if (!cookie) throw unauthenticated();
    // Cookie-authenticated write: Origin first, before touching the session.
    if (!SAFE_METHODS.has(req.method.toUpperCase())) assertSameOrigin(first(req.headers.origin), this.cfg.publicUrl);

    const idHash = sha256(cookie);
    let session: SessionRow | undefined;
    try {
      session = await this.sessions.get(cookie);
    } catch (e) {
      this.warn('Customer session row unreadable; deleting it', e);
      await this.sessions.delete(idHash);
      throw unauthenticated();
    }
    if (!session) throw unauthenticated();
    const owner = session.userId;
    const end = async (): Promise<AuthError> => {
      await this.sessions.delete(idHash);
      await this.revoker.destroyProviderSessions(owner);
      return unauthenticated();
    };
    const now = Date.now();
    if (session.idleExpiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) throw await end();

    const customer = await this.customers.findById(owner);
    if (!customer || customer.status !== 'active') throw await end();

    // Same as the admin path (spec §6.5 step 4): refresh near expiry, serialised per session.
    if (this.refresher.needsRefresh(session, now)) {
      const ok = await this.refresher.refresh(session);
      if (!ok) {
        await this.sessions.delete(idHash).catch(() => {});
        throw unauthenticated();
      }
    }
    await this.sessions.touch(idHash);
    return {
      customer: toRequestCustomer(customer, 'cookie', STOREFRONT_CLIENT_ID),
      auth: { via: 'cookie', idHash },
    };
  }

  /** Error name only: messages may carry token-endpoint responses. */
  private warn(what: string, e: unknown): void {
    this.logger.warn(`${what}: ${(e as Error)?.name ?? 'Error'}`);
  }
}
