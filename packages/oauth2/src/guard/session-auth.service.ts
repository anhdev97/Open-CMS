import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { isSecureUrl, parseCookies, serializeCookie } from '../bff/cookies';
import { OidcClient } from '../bff/oidc-client';
import { SessionRefresher } from '../bff/session-refresher';
import { SessionStore, type SessionRow } from '../bff/session.store';
import type { OAuth2Config } from '../config/schema';
import { GRANT_REVOKER, OAUTH2_CONFIG, SESSION_COOKIE } from '../constants';
import { AuthError } from '../errors';
import { sha256 } from '../security/crypto';
import { UserService, type GrantRevoker } from '../users/user.service';
import type { RequestAuthSession, RequestUser } from './current-user.decorator';

export type AuthenticatedRequest = Request & { user?: RequestUser; authSession?: RequestAuthSession };

/**
 * Session validation of spec §6.5 steps 2–6, shared by AuthGuard and `GET /api/auth/me` (which is public
 * so that it can answer setup_required itself). Every 401 clears `oc_session`.
 */
@Injectable()
export class SessionAuthenticator {
  private readonly logger = new Logger('OAuth2');
  private readonly secure: boolean;
  private readonly refresher: SessionRefresher;

  constructor(
    @Inject(OAUTH2_CONFIG) cfg: OAuth2Config,
    @Inject(SessionStore) private readonly sessions: SessionStore,
    @Inject(UserService) private readonly users: UserService,
    @Inject(OidcClient) oidc: OidcClient,
    @Inject(GRANT_REVOKER) private readonly revoker: GrantRevoker,
  ) {
    this.secure = isSecureUrl(cfg.publicUrl);
    this.refresher = new SessionRefresher(sessions, oidc);
  }

  clearCookie(res: Response): void {
    res.append('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { path: '/', maxAge: 0, secure: this.secure }));
  }

  /** Validates the request's session; on success sets `req.user` / `req.authSession` and returns the user. */
  async authenticate(req: AuthenticatedRequest, res: Response): Promise<RequestUser> {
    const unauthenticated = (): AuthError => {
      this.clearCookie(res);
      return new AuthError('unauthenticated', 401, 'Authentication required');
    };

    // Step 2: look the session up by sha256(cookie).
    const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!cookie) throw unauthenticated();
    const idHash = sha256(cookie);
    let session: SessionRow | undefined;
    try {
      session = await this.sessions.get(cookie);
    } catch (e) {
      // Row exists but cannot be opened (secret rotated, corrupt data): no usable session.
      this.warn('Session row unreadable; deleting it', e);
      await this.sessions.delete(idHash);
      throw unauthenticated();
    }
    if (!session) throw unauthenticated();
    const now = Date.now();
    // C1: a BFF session that ends here also ends the user's provider session, so the next
    // /api/auth/login cannot be silently re-authenticated by it.
    const endSession = async (userId: string): Promise<AuthError> => {
      await this.sessions.delete(idHash);
      await this.revoker.destroyProviderSessions(userId);
      return unauthenticated();
    };
    if (session.idleExpiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) {
      throw await endSession(session.userId);
    }

    // Step 3: the user must still exist and be active.
    const user = await this.users.findById(session.userId);
    if (!user || user.status !== 'active') throw await endSession(session.userId);

    // Step 4: refresh near expiry, serialised per session.
    if (this.refresher.needsRefresh(session, now)) {
      const ok = await this.refresher.refresh(session);
      if (!ok) {
        await this.sessions.delete(idHash).catch(() => {});
        throw unauthenticated();
      }
    }

    // Step 5: sliding idle expiry (at most one write a minute, clamped to absolute).
    await this.sessions.touch(idHash);

    // Step 6.
    const result: RequestUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      locale: user.locale,
      groups: user.groups,
      permissions: user.permissions,
      isSuperAdmin: user.isSuperAdmin,
    };
    req.user = result;
    req.authSession = { idHash };
    return result;
  }

  /** Error name only: messages may carry token-endpoint responses. */
  private warn(what: string, e: unknown): void {
    this.logger.warn(`${what}: ${(e as Error)?.name ?? 'Error'}`);
  }
}
