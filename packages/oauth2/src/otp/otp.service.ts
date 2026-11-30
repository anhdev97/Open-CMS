import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { AuditService } from '../audit/audit.service';
import { OAUTH2_CONFIG, OAUTH2_DB, RATE_LIMITER } from '../constants';
import type { OAuth2Config } from '../config/schema';
import type { IdentifierKind } from '../customers/identifier';
import type { AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { deriveKey } from '../security/crypto';
import type { RateLimiter } from '../security/rate-limiter';
import { OTP_OPTIONS, RandomOtpGenerator, type OtpChannel, type OtpGenerator, type OtpOptions, type OtpPurpose, type OtpSender } from './otp.types';

const HOUR = 3600;

/** Why a code was refused: no live code, past its TTL, out of attempts, or simply wrong. */
export type OtpFailureReason = 'no_code' | 'expired' | 'exhausted' | 'wrong_code';

/**
 * A refused code. `code` is what the caller answers with; `reason` is the real cause (for audit only). With
 * `uniformErrors` every refusal is `invalid_code`, so "no code was ever issued" (unknown / disabled / owned-by-another
 * identifiers) cannot be told apart from "the code expired" or "attempts are used up".
 */
export class OtpRejectedError extends AuthError {
  constructor(code: 'invalid_code' | 'code_expired', readonly reason: OtpFailureReason) {
    super(code, 401);
  }
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger('OtpService');
  private readonly key: Buffer;
  private readonly generator: OtpGenerator;
  private readonly senders: Partial<Record<OtpChannel, OtpSender>>;

  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OTP_OPTIONS) opts: OtpOptions,
  ) {
    this.key = deriveKey(cfg.secret, 'otp');
    this.generator = opts.generator ?? new RandomOtpGenerator();
    this.senders = opts.senders ?? {};
  }

  private hash(purpose: OtpPurpose, kind: IdentifierKind, value: string, code: string): string {
    return createHmac('sha256', this.key).update(`${purpose}\n${kind}\n${value}\n${code}`).digest('hex');
  }

  /**
   * Rate limits apply whether or not `deliver` is set, so the answer (202 or 429) does not depend on whether the
   * identifier has an account. With `deliver: false` nothing is stored or sent.
   */
  async request(i: { kind: IdentifierKind; value: string; purpose: OtpPurpose; ip?: string; deliver: boolean }): Promise<{ resendAfterSec: number }> {
    const o = this.cfg.storefront.otp;
    const idKey = `${i.kind}:${i.value}`;
    const cool = this.limiter.hit(`otp:cool:${i.purpose}:${idKey}`, 1, o.resendSec);
    if (!cool.ok) throw new AuthError('rate_limited', 429, undefined, { retryAfterSec: cool.retryAfterSec });
    const perId = this.limiter.hit(`otp:id:${idKey}`, o.perIdentifierPerHour, HOUR);
    if (!perId.ok) throw new AuthError('rate_limited', 429, undefined, { retryAfterSec: perId.retryAfterSec });
    if (i.ip) {
      const perIp = this.limiter.hit(`otp:ip:${i.ip}`, o.perIpPerHour, HOUR);
      if (!perIp.ok) throw new AuthError('rate_limited', 429, undefined, { retryAfterSec: perIp.retryAfterSec });
    }

    const result = { resendAfterSec: o.resendSec };
    if (!i.deliver) return result;

    // Same synchronous path as deliver:false up to here; storing and sending happen in the background so the
    // response time does not depend on whether the identifier has an account.
    setImmediate(() => {
      void this.storeAndSend(i.kind, i.value, i.purpose, i.ip);
    });
    return result;
  }

  private async storeAndSend(kind: IdentifierKind, value: string, purpose: OtpPurpose, ip?: string): Promise<void> {
    try {
      const o = this.cfg.storefront.otp;
      const code = this.generator.generate();
      const now = new Date();
      await this.db.transaction().execute(async (trx) => {
        await trx
          .updateTable('auth_customer_otps')
          .set({ consumed_at: now })
          .where('kind', '=', kind)
          .where('value', '=', value)
          .where('purpose', '=', purpose)
          .where('consumed_at', 'is', null)
          .execute();
        await trx
          .insertInto('auth_customer_otps')
          .values({
            purpose, kind, value,
            code_hash: this.hash(purpose, kind, value, code),
            expires_at: new Date(now.getTime() + o.ttlSec * 1000),
            created_at: now,
            ip: ip ?? null,
          })
          .execute();
      });
      const channel: OtpChannel = kind === 'phone' ? 'sms' : 'email';
      const sender = this.senders[channel];
      if (!sender) throw new Error('no sender');
      await sender.send({ channel, to: value, code, purpose });
    } catch (e) {
      // Class name only: the message may echo the code or the recipient.
      this.logger.error(`OTP delivery failed (${purpose}, ${kind}): ${(e as Error)?.name ?? 'Error'}`);
      try {
        await this.audit.record({ type: 'customer.otp_failed', ip, meta: { purpose, kind, reason: 'delivery' } });
      } catch {
        this.logger.error('Could not audit OTP failure');
      }
    }
  }

  /**
   * Consumes the live code when it matches. Refusals throw `OtpRejectedError` (401): `invalid_code` or
   * `code_expired`, or always `invalid_code` with `opts.uniformErrors` (every customer-facing route uses it).
   */
  async verify(
    i: { kind: IdentifierKind; value: string; purpose: OtpPurpose; code: string },
    opts: { uniformErrors?: boolean } = {},
  ): Promise<void> {
    const reject = (reason: OtpFailureReason) =>
      new OtpRejectedError(opts.uniformErrors || reason === 'no_code' || reason === 'wrong_code' ? 'invalid_code' : 'code_expired', reason);
    const max = this.cfg.storefront.otp.maxAttempts;
    const now = new Date();
    const target = this.db
      .selectFrom('auth_customer_otps')
      .select('id')
      .where('kind', '=', i.kind)
      .where('value', '=', i.value)
      .where('purpose', '=', i.purpose)
      .where('consumed_at', 'is', null)
      .orderBy('created_at', 'desc')
      .limit(1);
    // Reserve an attempt atomically before comparing, so parallel verifies cannot exceed maxAttempts.
    const reserved = await this.db
      .updateTable('auth_customer_otps')
      .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
      .where('id', '=', target)
      .where('consumed_at', 'is', null)
      .where('attempts', '<', max)
      .where('expires_at', '>', now)
      .returning(['id', 'attempts', 'code_hash'])
      .executeTakeFirst();
    if (!reserved) {
      // Distinguish "a live code exists but is expired / out of attempts" from "no live code".
      const live = await this.db
        .selectFrom('auth_customer_otps')
        .select('id')
        .where('kind', '=', i.kind)
        .where('value', '=', i.value)
        .where('purpose', '=', i.purpose)
        .where('consumed_at', 'is', null)
        .limit(1)
        .select('expires_at')
        .executeTakeFirst();
      if (!live) throw reject('no_code');
      throw reject(new Date(live.expires_at) <= now ? 'expired' : 'exhausted');
    }

    const expected = Buffer.from(reserved.code_hash, 'hex');
    const actual = Buffer.from(this.hash(i.purpose, i.kind, i.value, String(i.code ?? '')), 'hex');
    const match = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (match) {
      const consumed = await this.db
        .updateTable('auth_customer_otps')
        .set({ consumed_at: new Date() })
        .where('id', '=', reserved.id)
        .where('consumed_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (consumed) return;
    } else {
      await this.audit.record({ type: 'customer.otp_failed', meta: { purpose: i.purpose, kind: i.kind, reason: 'wrong_code' } });
    }
    // A match that lost the consume race is an already-used code.
    throw reject(!match && reserved.attempts >= max ? 'exhausted' : match ? 'no_code' : 'wrong_code');
  }
}
