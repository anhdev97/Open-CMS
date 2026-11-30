import { Inject, Injectable } from '@nestjs/common';
import type { SessionStore } from '../bff/session.store';
import { CUSTOMER_SESSIONS, GRANT_REVOKER } from '../constants';
import type { GrantRevoker } from '../users/user.service';

/**
 * Ends a customer's sign-ins in one place: BFF session rows (`auth_customer_sessions`), provider grants (with every
 * code / access / refresh token issued under them, so mobile and web tokens stop working at once) and provider
 * sessions. Used by password change (keeping the current credential) and password reset (everything); admin
 * disabling reuses it.
 */
@Injectable()
export class CustomerSessionsRevoker {
  constructor(
    @Inject(CUSTOMER_SESSIONS) private readonly sessions: SessionStore,
    @Inject(GRANT_REVOKER) private readonly grants: GrantRevoker,
  ) {}

  /**
   * To keep the caller's own credential working pass its session (`exceptSessionId`, cookie) and its grant
   * (`exceptGrantId`; for a cookie session `SessionStore.grantIdOf`, for a bearer token the token's grant).
   */
  async revokeAll(customerId: string, opts: { exceptSessionId?: string; exceptGrantId?: string } = {}): Promise<void> {
    await this.sessions.deleteByOwner(customerId, opts.exceptSessionId);
    await this.grants.revokeAllGrants(customerId, opts.exceptGrantId ? { exceptGrantId: opts.exceptGrantId } : {});
  }
}
