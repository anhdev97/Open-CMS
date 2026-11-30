import { Body, Controller, HttpCode, Inject, Logger, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { realmOf } from '../clients/clients';
import type { OAuth2Config } from '../config/schema';
import { OAUTH2_CONFIG, OAUTH2_DB, RATE_LIMITER } from '../constants';
import { AuthHookRunner, type SignUpInput } from '../customers/auth-hooks';
import { CustomerService, type Customer } from '../customers/customer.service';
import { normalizeIdentifier, type IdentifierKind } from '../customers/identifier';
import { SignInSettingsService } from '../customers/sign-in-settings.service';
import type { AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { Public } from '../guard/public.decorator';
import { OtpRejectedError, OtpService } from '../otp/otp.service';
import { assertSameOrigin } from '../security/origin';
import { PasswordService } from '../security/password';
import type { RateLimiter } from '../security/rate-limiter';
import { parseBody } from '../security/validate';
import { InteractionExpired, InteractionService } from './interaction.service';

const identifier = z.string().min(1).max(320);
const otpSchema = z.object({ identifier });
const verifySchema = z.object({
  identifier,
  code: z.string().min(1).max(16),
  name: z.string().trim().min(1).max(200).optional(),
});
const passwordSchema = z.object({
  identifier,
  // Never trimmed: leading/trailing spaces are part of the password.
  password: z.string().min(1).max(1024),
});

type Expired = { redirectTo: string };
type Method = 'otp' | 'password';
type Id = { kind: IdentifierKind; value: string };
type Ctx = { ip: string; userAgent?: string };
type FailReason = 'invalid_credentials' | 'account_disabled' | 'invalid_code' | 'code_expired' | 'rate_limited';

const AMR: Record<Method, string> = { otp: 'otp', password: 'pwd' };

/**
 * Spec "Interaction routes (customer clients only)". Customer sign-in for interactions of the storefront clients;
 * an interaction of any other client answers 404 (and the admin `:uid/login` refuses customer interactions).
 *
 * The account always comes from the verified identifier: the interaction's own session/account (which may belong
 * to the admin realm or to a previous customer in the same browser) is never read.
 */
@Public()
@Controller('oauth2/interaction')
export class CustomerInteractionController {
  private readonly logger = new Logger('CustomerInteraction');

  constructor(
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(InteractionService) private readonly interactions: InteractionService,
    @Inject(CustomerService) private readonly customers: CustomerService,
    @Inject(SignInSettingsService) private readonly settings: SignInSettingsService,
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(AuthHookRunner) private readonly hooks: AuthHookRunner,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  /** `POST otp` `{ identifier }` → `202 { resendAfterSec }` for known, unknown and disabled accounts alike. */
  @Post(':uid/customer/otp')
  async requestOtp(
    @Req() req: Request,
    @Res() res: Response,
    @Param('uid') uid: string,
    @Body() body: unknown,
  ): Promise<void> {
    const ctx = await this.begin(req, res, uid);
    if ('redirectTo' in ctx) {
      res.status(200).json(ctx);
      return;
    }
    const id = this.identify(parseBody(otpSchema, body).identifier);
    // Reveals configuration (kind / method off), never accounts.
    await this.settings.assertAllowed(id.kind, 'otp');
    // The same lookup runs for every identifier; only `deliver` differs, and OtpService answers the same either way.
    const existing = await this.lookup(id);
    const deliver = !existing || existing.status === 'active';
    const out = await this.otp.request({ ...id, purpose: 'login', ip: ctx.ip, deliver });
    await this.audit.record({
      type: 'customer.otp_sent',
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      meta: { kind: id.kind, purpose: 'login', ...(existing ? { customerId: existing.id } : {}), ...(deliver ? {} : { suppressed: true }) },
    });
    res.status(202).json(out);
  }

  /** `POST otp/verify` `{ identifier, code, name? }` → `{ redirectTo }`; unknown identifiers sign up. */
  @Post(':uid/customer/otp/verify')
  @HttpCode(200)
  async verifyOtp(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('uid') uid: string,
    @Body() body: unknown,
  ): Promise<{ redirectTo: string }> {
    const ctx = await this.begin(req, res, uid);
    if ('redirectTo' in ctx) return ctx;
    const parsed = parseBody(verifySchema, body);
    const id = this.identify(parsed.identifier);
    await this.settings.assertAllowed(id.kind, 'otp');
    await this.limit(ctx, id, 'otp');

    try {
      // Uniform answer: a disabled account (never given a code) must look like an expired / used-up code.
      await this.otp.verify({ ...id, purpose: 'login', code: parsed.code }, { uniformErrors: true });
    } catch (e) {
      if (e instanceof OtpRejectedError) {
        await this.failed(ctx, 'otp', e.reason === 'expired' || e.reason === 'exhausted' ? 'code_expired' : 'invalid_code');
      }
      throw e;
    }

    // The code proves possession of the identifier; from here on the account is the identifier's.
    const existing = await this.lookup(id);
    let customerId: string;
    if (existing) {
      if (existing.status !== 'active') {
        await this.failed(ctx, 'otp', 'account_disabled', existing.id);
        throw new AuthError('account_disabled', 403, 'Account is disabled');
      }
      if (!existing.verified) await this.customers.markVerified(existing.identifierId);
      customerId = existing.id;
    } else {
      customerId = (await this.signUp(id, parsed.name, ctx)).id;
    }
    return this.finish(req, res, uid, customerId, 'otp', ctx);
  }

  /** `POST password` `{ identifier, password }` → `{ redirectTo }`; verified identifiers only. */
  @Post(':uid/customer/password')
  @HttpCode(200)
  async password(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('uid') uid: string,
    @Body() body: unknown,
  ): Promise<{ redirectTo: string }> {
    const ctx = await this.begin(req, res, uid);
    if ('redirectTo' in ctx) return ctx;
    const parsed = parseBody(passwordSchema, body);
    const id = this.identify(parsed.identifier);
    await this.settings.assertAllowed(id.kind, 'password');
    await this.limit(ctx, id, 'password');

    const invalid = () => new AuthError('invalid_credentials', 401, 'Invalid identifier or password');
    const customer = await this.lookup(id);
    if (!customer || !customer.passwordHash || !customer.verified) {
      // Same cost as a real verification, so unknown / unverified / password-less identifiers are not distinguishable.
      await this.passwords.verifyDummy(parsed.password);
      await this.failed(ctx, 'password', 'invalid_credentials', customer?.id);
      throw invalid();
    }
    if (!(await this.passwords.verify(customer.passwordHash, parsed.password))) {
      await this.failed(ctx, 'password', 'invalid_credentials', customer.id);
      throw invalid();
    }
    if (customer.status !== 'active') {
      await this.failed(ctx, 'password', 'account_disabled', customer.id);
      throw new AuthError('account_disabled', 403, 'Account is disabled');
    }
    return this.finish(req, res, uid, customer.id, 'password', ctx);
  }

  /**
   * The account behind an identifier in one indexed query, whether or not it exists (CustomerService.findByIdentifier
   * runs a second query for known identifiers only, which would make known identifiers measurably slower).
   */
  private async lookup(id: Id): Promise<
    { id: string; status: string; passwordHash: string | null; identifierId: string; verified: boolean } | undefined
  > {
    const row = await this.db
      .selectFrom('auth_customer_identifiers as i')
      .innerJoin('auth_customers as c', 'c.id', 'i.customer_id')
      .select(['c.id', 'c.status', 'c.password_hash', 'i.id as identifier_id', 'i.verified_at'])
      .where('i.kind', '=', id.kind)
      .where('i.value', '=', id.value)
      .executeTakeFirst();
    if (!row) return undefined;
    return {
      id: row.id,
      status: row.status,
      passwordHash: row.password_hash,
      identifierId: row.identifier_id,
      verified: row.verified_at !== null,
    };
  }

  private expired(): Expired {
    const path = this.cfg.storefront.loginPath;
    return { redirectTo: `${path}${path.includes('?') ? '&' : '?'}error=login_expired` };
  }

  /**
   * no-store, same-origin check, then the interaction: expired → `{ redirectTo }`; not a customer client → 404.
   */
  private async begin(req: Request, res: Response, uid: string): Promise<Ctx | Expired> {
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    assertSameOrigin(Array.isArray(origin) ? origin[0] : origin, this.cfg.publicUrl);
    let clientId: string;
    try {
      clientId = await this.interactions.clientIdOf(req, res, uid);
    } catch (e) {
      if (e instanceof InteractionExpired) return this.expired();
      throw e;
    }
    if (realmOf(clientId) !== 'customer') throw new AuthError('not_found', 404, 'Not found');
    const ua = req.headers['user-agent'];
    return { ip: req.ip ?? 'unknown', userAgent: typeof ua === 'string' ? ua : undefined };
  }

  private identify(raw: string): Id {
    const id = normalizeIdentifier(raw, this.cfg.storefront.phoneRegion);
    if (!id) throw new AuthError('invalid_identifier', 422, 'Enter a valid email address or phone number');
    return id;
  }

  /** IP first; the identifier key is only created for an IP that is not limited (as admin login, M4). */
  private async limit(ctx: Ctx, id: Id, method: Method): Promise<void> {
    const { loginPerEmail, loginPerIp } = this.cfg.rateLimit;
    const byIp = this.limiter.hit(`customer-login:ip:${ctx.ip}`, loginPerIp.limit, loginPerIp.windowSec);
    const byId = byIp.ok
      ? this.limiter.hit(`customer-login:id:${id.kind}:${id.value}`, loginPerEmail.limit, loginPerEmail.windowSec)
      : { ok: true, retryAfterSec: 0 };
    if (byIp.ok && byId.ok) return;
    // Audited without an account lookup, so blocked attempts leak nothing about accounts.
    await this.failed(ctx, method, 'rate_limited');
    throw new AuthError('rate_limited', 429, 'Too many attempts', {
      retryAfterSec: Math.max(byIp.retryAfterSec, byId.retryAfterSec),
    });
  }

  private async failed(ctx: Ctx, method: Method, reason: FailReason, customerId?: string): Promise<void> {
    await this.audit.record({
      type: 'customer.login_failed',
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      meta: { method, reason, ...(customerId ? { customerId } : {}) },
    });
  }

  /**
   * Sign-up after a verified OTP: `beforeSignUp` and the insert share one transaction (hooks get it as `ctx.db`), so
   * a rejecting hook or a failing insert leaves no customer. Hooks may set the name only: the identifier is always the
   * one the code was just verified for, stored verified (a different identifier from a hook is ignored and logged).
   */
  private async signUp(id: Id, name: string | undefined, ctx: Ctx): Promise<Customer> {
    const customer = await this.db.transaction().execute(async (trx) => {
      const input: SignUpInput = name === undefined ? { identifier: { ...id } } : { identifier: { ...id }, name };
      const out = await this.hooks.beforeSignUp(input, { db: trx, ip: ctx.ip, userAgent: ctx.userAgent });
      const back = out.identifier as { kind?: unknown; value?: unknown } | undefined;
      if (back && (back.kind !== id.kind || back.value !== id.value)) {
        this.logger.warn('beforeSignUp returned a different identifier; ignored (hooks may only change the name)');
      }
      const finalName = typeof out.name === 'string' && out.name.trim() ? out.name.trim() : null;
      return this.customers.createWithIdentifier({ ...id, name: finalName }, true, trx);
    });
    await this.audit.record({
      type: 'customer.signup',
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      meta: { customerId: customer.id, kind: id.kind, method: 'otp' },
    });
    await this.hooks.after('afterSignUp', customer, { db: this.db, ip: ctx.ip, userAgent: ctx.userAgent });
    return customer;
  }

  private async finish(req: Request, res: Response, uid: string, customerId: string, method: Method, ctx: Ctx): Promise<{ redirectTo: string }> {
    let out: { redirectTo: string };
    try {
      out = await this.interactions.finishLogin(req, res, uid, customerId, { amr: [AMR[method]] });
    } catch (e) {
      if (e instanceof InteractionExpired) return this.expired();
      throw e;
    }
    await this.customers.touchLogin(customerId);
    await this.audit.record({
      type: 'customer.login_succeeded',
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      meta: { customerId, method },
    });
    return out;
  }
}
