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

    const latest = await this.db
      .selectFrom('auth_customer_otps')
      .select('created_at')
      .where('kind', '=', i.kind)
      .where('value', '=', i.value)
      .where('purpose', '=', i.purpose)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (latest) {
      const waitMs = new Date(latest.created_at).getTime() + o.resendSec * 1000 - Date.now();
      if (waitMs > 0) throw new AuthError('rate_limited', 429, undefined, { retryAfterSec: Math.ceil(waitMs / 1000) });
    }

    const code = this.generator.generate();
    const now = new Date();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('auth_customer_otps')
        .set({ consumed_at: now })
        .where('kind', '=', i.kind)
        .where('value', '=', i.value)
        .where('purpose', '=', i.purpose)
        .where('consumed_at', 'is', null)
        .execute();
      await trx
        .insertInto('auth_customer_otps')
        .values({
          purpose: i.purpose,
          kind: i.kind,
          value: i.value,
          code_hash: this.hash(i.purpose, i.kind, i.value, code),
          expires_at: new Date(now.getTime() + o.ttlSec * 1000),
          created_at: now,
          ip: i.ip ?? null,
        })
        .execute();
    });

    const channel: OtpChannel = i.kind === 'phone' ? 'sms' : 'email';
    setImmediate(() => {
      void this.deliver(channel, i.value, code, i.purpose, i.kind, i.ip);
    });
    return result;
  }

  private async deliver(channel: OtpChannel, to: string, code: string, purpose: OtpPurpose, kind: IdentifierKind, ip?: string): Promise<void> {
    try {
      const sender = this.senders[channel];
      if (!sender) throw new Error(`no OTP sender for channel ${channel}`);
      await sender.send({ channel, to, code, purpose });
    } catch (e) {
      this.logger.error(`OTP delivery failed (${purpose}, ${kind}): ${(e as Error)?.message ?? 'unknown error'}`);
      try {
        await this.audit.record({ type: 'customer.otp_failed', ip, meta: { purpose, kind } });
      } catch (ae) {
        this.logger.error(`Could not audit OTP failure: ${(ae as Error)?.message ?? 'unknown error'}`);
      }
    }
  }

  async verify(i: { kind: IdentifierKind; value: string; purpose: OtpPurpose; code: string }): Promise<void> {
    const max = this.cfg.storefront.otp.maxAttempts;
    const row = await this.db
      .selectFrom('auth_customer_otps')
      .selectAll()
      .where('kind', '=', i.kind)
      .where('value', '=', i.value)
      .where('purpose', '=', i.purpose)
      .where('consumed_at', 'is', null)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) throw new AuthError('invalid_code', 401);
    if (new Date(row.expires_at).getTime() <= Date.now() || row.attempts >= max) throw new AuthError('code_expired', 401);

    const expected = Buffer.from(row.code_hash, 'hex');
    const actual = Buffer.from(this.hash(i.purpose, i.kind, i.value, String(i.code ?? '')), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      const upd = await this.db
        .updateTable('auth_customer_otps')
        .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
        .where('id', '=', row.id)
        .where('consumed_at', 'is', null)
        .returning('attempts')
        .executeTakeFirst();
      await this.audit.record({ type: 'customer.otp_failed', meta: { purpose: i.purpose, kind: i.kind } });
      throw new AuthError(upd && upd.attempts >= max ? 'code_expired' : 'invalid_code', 401);
    }

    const consumed = await this.db
      .updateTable('auth_customer_otps')
      .set({ consumed_at: new Date() })
      .where('id', '=', row.id)
      .where('consumed_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!consumed) throw new AuthError('invalid_code', 401);
  }
}
