import { Logger } from '@nestjs/common';
import type { OidcClient } from './oidc-client';
import { REFRESH_LEASE_SEC, type SessionRow, type SessionStore } from './session.store';

/** Refresh when the access token has less than this left (spec §6.5 step 4). */
export const REFRESH_MARGIN_MS = 60_000;
/** A request that lost the refresh lease polls this often, for at most the lease length. */
const LEASE_POLL_MS = 100;
const LEASE_WAIT_MS = REFRESH_LEASE_SEC * 1000;

/**
 * Access-token refresh of a BFF session (admin or customer store, with that realm's OidcClient).
 *
 * In-process single-flight per session in front of the DB lease (R18): concurrent requests of one
 * session await the same refresh. No DB connection or transaction is held while the HTTP call to
 * /oauth2/token runs (that endpoint needs the same pool).
 */
export class SessionRefresher {
  private readonly logger = new Logger('OAuth2');
  private readonly refreshing = new Map<string, Promise<boolean>>();

  constructor(
    private readonly sessions: SessionStore,
    private readonly oidc: OidcClient,
  ) {}

  /** True when the session's access token is within REFRESH_MARGIN_MS of expiry (or past it). */
  needsRefresh(session: SessionRow, now = Date.now()): boolean {
    return !!session.accessExpiresAt && session.accessExpiresAt.getTime() - now < REFRESH_MARGIN_MS;
  }

  /** False when the session vanished or the refresh failed or timed out (the caller destroys the session). */
  refresh(read: SessionRow): Promise<boolean> {
    const inFlight = this.refreshing.get(read.idHash);
    if (inFlight) return inFlight;
    const p = this.refreshLeased(read).finally(() => this.refreshing.delete(read.idHash));
    this.refreshing.set(read.idHash, p);
    return p;
  }

  private async refreshLeased(read: SessionRow): Promise<boolean> {
    const seen = read.accessExpiresAt?.getTime() ?? -Infinity;
    const fresher = (row: SessionRow | undefined) => (row?.accessExpiresAt?.getTime() ?? -Infinity) > seen;
    let row: SessionRow | undefined;
    try {
      row = await this.sessions.claimRefresh(read.idHash);
    } catch (e) {
      this.warn('Refresh lease claim failed', e);
      return false;
    }
    if (!row) return this.awaitOtherRefresh(read.idHash, fresher);

    // Winner. Another instance may have finished between our read and the claim.
    if (fresher(row) || !row.refreshToken) {
      await this.sessions.releaseRefresh(read.idHash).catch(() => {});
      return fresher(row);
    }
    try {
      const tokens = await this.oidc.refresh(row.refreshToken);
      await this.sessions.completeRefresh(read.idHash, tokens);
      return true;
    } catch (e) {
      this.warn('Token refresh failed', e);
      await this.sessions.releaseRefresh(read.idHash).catch(() => {});
      return false;
    }
  }

  /** Loser of the lease: poll until the holder has stored newer tokens (→ reuse) or give up. */
  private async awaitOtherRefresh(idHash: string, fresher: (row: SessionRow | undefined) => boolean): Promise<boolean> {
    const deadline = Date.now() + LEASE_WAIT_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, LEASE_POLL_MS));
      let row: SessionRow | undefined;
      try {
        row = await this.sessions.getByHash(idHash);
      } catch {
        return false;
      }
      if (!row) return false;
      if (fresher(row)) return true;
    }
    this.logger.warn('Timed out waiting for another refresh of the session');
    return false;
  }

  /** Error name only: messages may carry token-endpoint responses. */
  private warn(what: string, e: unknown): void {
    this.logger.warn(`${what}: ${(e as Error)?.name ?? 'Error'}`);
  }
}
