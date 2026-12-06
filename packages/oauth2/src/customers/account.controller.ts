import { Body, Controller, Delete, HttpCode, Inject, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { SessionStore } from '../bff/session.store';
import type { OAuth2Config } from '../config/schema';
import { CUSTOMER_SESSIONS, OAUTH2_CONFIG, OAUTH2_DB, RATE_LIMITER } from '../constants';
import type { AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { CurrentCustomer, CustomerAuth, type RequestCustomer } from '../guard/customer-auth.decorator';
import type { CustomerRequest } from '../guard/customer-authenticator';
import { Public } from '../guard/public.decorator';
import { OtpRejectedError, OtpService } from '../otp/otp.service';
import type { OtpPurpose } from '../otp/otp.types';
import { CorsOriginsService } from '../cors/cors-origins.service';
import { assertSameOrigin } from '../security/origin';
import { PasswordService } from '../security/password';
import type { RateLimiter } from '../security/rate-limiter';
import { parseBody } from '../security/validate';
import { AuthHookRunner } from './auth-hooks';
import { CustomerSessionsRevoker } from './customer-sessions.revoker';
import { CustomerService, type Customer } from './customer.service';
import { normalizeIdentifier, type IdentifierKind } from './identifier';
import { SignInSettingsService } from './sign-in-settings.service';

const identifier = z.string().min(1).max(320);
// Never trimmed: leading/trailing spaces are part of a password. Length rules are PasswordService's (422 weak_password).
const password = z.string().max(1024);
const code = z.string().min(1).max(16);

const passwordSchema = z.object({ currentPassword: password.optional(), newPassword: password }).strict();
const resetSchema = z.object({ identifier }).strict();
const resetConfirmSchema = z.object({ identifier, code, newPassword: password }).strict();
const nameSchema = z.object({ name: z.string().trim().max(200).nullable() }).strict();
const addIdentifierSchema = z.object({ identifier }).strict();
const verifyIdentifierSchema = z.object({ identifier, code }).strict();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Id = { kind: IdentifierKind; value: string };
type Ctx = { ip?: string; userAgent?: string };

const ctxOf = (req: Request): Ctx => {
  const ua = req.headers['user-agent'];
  return { ip: req.ip, userAgent: typeof ua === 'string' ? ua : undefined };
};

function identify(raw: string, region: string): Id {
  const id = normalizeIdentifier(raw, region);
  if (!id) throw new AuthError('invalid_identifier', 422, 'Enter a valid email address or phone number');
  return id;
}

/** PasswordService's rules (admin `password.minLength`, max length) and "not equal to any of the identifiers". */
function validatePassword(passwords: PasswordService, pw: string, identifiers: string[]): void {
  for (const v of identifiers.length ? identifiers : ['']) passwords.validate(pw, v);
}

/**
 * Verifies with uniform errors (every refusal is `401 invalid_code`, so an identifier that never got a code — unknown,
 * disabled, owned by another customer — looks like an expired or used-up one). The real reason is audited as
 * `customer.otp_failed`; wrong codes are already audited by OtpService itself.
 */
async function verifyUniform(
  otp: OtpService,
  audit: AuditService,
  i: Id & { purpose: OtpPurpose; code: string },
  ctx: Ctx,
  customerId?: string,
): Promise<void> {
  try {
    await otp.verify(i, { uniformErrors: true });
  } catch (e) {
    if (e instanceof OtpRejectedError && e.reason !== 'wrong_code') {
      await audit.record({
        type: 'customer.otp_failed',
        ...ctx,
        meta: { purpose: i.purpose, kind: i.kind, reason: e.reason, ...(customerId ? { customerId } : {}) },
      });
    }
    throw e;
  }
}

/**
 * Spec "Customer API": the signed-in customer's own account (`@CustomerAuth()`: the site's cookie, or a mobile/web
 * bearer token). Cookie writes are Origin-checked by the guard. Every answer is `no-store`.
 */
@CustomerAuth()
@Controller('api/customer/account')
export class CustomerAccountController {
  constructor(
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(CustomerService) private readonly customers: CustomerService,
    @Inject(SignInSettingsService) private readonly settings: SignInSettingsService,
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuthHookRunner) private readonly hooks: AuthHookRunner,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(CUSTOMER_SESSIONS) private readonly sessions: SessionStore,
    @Inject(CustomerSessionsRevoker) private readonly revoker: CustomerSessionsRevoker,
  ) {}

  /**
   * `{ currentPassword?, newPassword }` → 204. With a password already set, `currentPassword` must match (else
   * `401 invalid_credentials`, also when missing); without one it is ignored (`reason: 'set'`). A change ends the
   * customer's other sessions and grants and keeps the calling credential.
   */
  @Post('password')
  @HttpCode(204)
  async password(
    @Req() req: CustomerRequest,
    @CurrentCustomer() me: RequestCustomer,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const { limit, windowSec } = this.cfg.rateLimit.loginPerEmail;
    const hit = this.limiter.hit(`customer-pwchange:${me.id}`, limit, windowSec);
    if (!hit.ok) throw new AuthError('rate_limited', 429, 'Too many attempts', { retryAfterSec: hit.retryAfterSec });

    const { currentPassword, newPassword } = parseBody(passwordSchema, body);
    const current = await this.customers.passwordHashOf(me.id);
    if (current === undefined) throw new AuthError('unauthenticated', 401, 'Not authenticated');
    const reason = current === null ? 'set' : 'change';
    if (current !== null) {
      const ok = currentPassword === undefined ? false : await this.passwords.verify(current, currentPassword);
      if (!ok) throw new AuthError('invalid_credentials', 401, 'Invalid credentials');
    }
    validatePassword(this.passwords, newPassword, me.identifiers.map((i) => i.value));
    await this.customers.setPassword(me.id, await this.passwords.hash(newPassword));

    if (reason === 'change') {
      // The old password may be known to someone else: end every other sign-in, keep this one.
      const auth = req.customerAuth!;
      if (auth.via === 'cookie') {
        await this.revoker.revokeAll(me.id, { exceptSessionId: auth.idHash, exceptGrantId: await this.sessions.grantIdOf(auth.idHash) });
      } else {
        await this.revoker.revokeAll(me.id, { exceptGrantId: auth.grantId });
      }
    }
    const ctx = ctxOf(req);
    await this.audit.record({
      type: reason === 'set' ? 'customer.password_set' : 'customer.password_changed',
      ...ctx,
      meta: { customerId: me.id, clientId: me.clientId },
    });
    const customer = await this.customers.findById(me.id);
    if (customer) await this.hooks.after('afterPasswordChange', customer, { db: this.db, ...ctx, reason });
  }

  /** `{ name }` (trimmed; empty or null clears it) → the customer. */
  @Patch()
  async update(
    @CurrentCustomer() me: RequestCustomer,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<Customer> {
    res.setHeader('Cache-Control', 'no-store');
    const { name } = parseBody(nameSchema, body);
    await this.customers.setName(me.id, name ? name : null);
    return this.load(me.id);
  }

  /**
   * `{ identifier }` → `202 { resendAfterSec }` and a `verify` code to it. An identifier that already has an owner
   * (another customer, or this one) gets the same answer and no code, so the answer never reveals ownership.
   */
  @Post('identifiers')
  @HttpCode(202)
  async addIdentifier(
    @Req() req: Request,
    @CurrentCustomer() me: RequestCustomer,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<{ resendAfterSec: number }> {
    res.setHeader('Cache-Control', 'no-store');
    const id = identify(parseBody(addIdentifierSchema, body).identifier, this.cfg.storefront.phoneRegion);
    await this.settings.assertKindEnabled(id.kind);
    // One indexed lookup whatever the outcome; only `deliver` differs and OtpService answers the same either way.
    const owner = await this.db
      .selectFrom('auth_customer_identifiers')
      .select('customer_id')
      .where('kind', '=', id.kind)
      .where('value', '=', id.value)
      .executeTakeFirst();
    const deliver = !owner;
    const out = await this.otp.request({ ...id, purpose: 'verify', ip: req.ip, deliver });
    await this.audit.record({
      type: 'customer.otp_sent',
      ...ctxOf(req),
      meta: { kind: id.kind, purpose: 'verify', customerId: me.id, ...(deliver ? {} : { suppressed: true }) },
    });
    return out;
  }

  /** `{ identifier, code }` → the customer with the identifier added, verified. Wrong / no code → 401 invalid_code. */
  @Post('identifiers/verify')
  @HttpCode(200)
  async verifyIdentifier(
    @Req() req: Request,
    @CurrentCustomer() me: RequestCustomer,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<Customer> {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = parseBody(verifyIdentifierSchema, body);
    const id = identify(parsed.identifier, this.cfg.storefront.phoneRegion);
    await this.settings.assertKindEnabled(id.kind);
    const { limit, windowSec } = this.cfg.rateLimit.loginPerEmail;
    const hit = this.limiter.hit(`customer-idverify:${me.id}`, limit, windowSec);
    if (!hit.ok) throw new AuthError('rate_limited', 429, 'Too many attempts', { retryAfterSec: hit.retryAfterSec });
    await verifyUniform(this.otp, this.audit, { ...id, purpose: 'verify', code: parsed.code }, ctxOf(req), me.id);
    // Taken between request and verify (or a code issued to another customer's request): 409 identifier_taken
    // only reaches someone who received the code, i.e. who controls the identifier.
    await this.customers.addIdentifier(me.id, id.kind, id.value, true);
    return this.load(me.id);
  }

  /** Removes one of the customer's identifiers; the last verified one → 409 last_identifier; not theirs → 404. */
  @Delete('identifiers/:id')
  async removeIdentifier(
    @CurrentCustomer() me: RequestCustomer,
    @Res({ passthrough: true }) res: Response,
    @Param('id') identifierId: string,
  ): Promise<Customer> {
    res.setHeader('Cache-Control', 'no-store');
    if (!UUID.test(identifierId)) throw new AuthError('not_found', 404, 'Identifier not found');
    return this.customers.removeIdentifier(me.id, identifierId);
  }

  private async load(id: string): Promise<Customer> {
    const c = await this.customers.findById(id);
    if (!c) throw new AuthError('unauthenticated', 401, 'Not authenticated');
    return c;
  }
}

/**
 * Public password reset (spec "Customer API"): `POST password-reset` sends a `reset` code; `POST
 * password-reset/confirm` sets the new password and ends every session and grant of the customer.
 *
 * Enumeration safety: for an enabled kind the request answers `202` after the same lookup for every identifier;
 * unknown, unverified, password-less and disabled accounts get no code (nothing stored or sent), so confirm then
 * fails `401 invalid_code` exactly like a wrong code. A browser call must come from the site's own Origin or an
 * admin-managed origin allowed with customer scope; a call without an Origin header (a mobile app) is accepted — no
 * ambient credential is used here.
 */
@Public()
@Controller('api/customer/auth/password-reset')
export class CustomerPasswordResetController {
  constructor(
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(CustomerService) private readonly customers: CustomerService,
    @Inject(SignInSettingsService) private readonly settings: SignInSettingsService,
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuthHookRunner) private readonly hooks: AuthHookRunner,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(CustomerSessionsRevoker) private readonly revoker: CustomerSessionsRevoker,
    @Inject(CorsOriginsService) private readonly cors: CorsOriginsService,
  ) {}

  @Post()
  @HttpCode(202)
  async request(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<{ resendAfterSec: number }> {
    await this.begin(req, res);
    const id = identify(parseBody(resetSchema, body).identifier, this.cfg.storefront.phoneRegion);
    // Reveals configuration (kind / password off), never accounts.
    await this.settings.assertAllowed(id.kind, 'password');
    const account = await this.lookup(id);
    const deliver = !!account && account.status === 'active' && account.verified && account.hasPassword;
    const out = await this.otp.request({ ...id, purpose: 'reset', ip: req.ip, deliver });
    await this.audit.record({
      type: 'customer.otp_sent',
      ...ctxOf(req),
      meta: { kind: id.kind, purpose: 'reset', ...(account ? { customerId: account.id } : {}), ...(deliver ? {} : { suppressed: true }) },
    });
    return out;
  }

  @Post('confirm')
  @HttpCode(204)
  async confirm(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown): Promise<void> {
    await this.begin(req, res);
    const parsed = parseBody(resetConfirmSchema, body);
    const id = identify(parsed.identifier, this.cfg.storefront.phoneRegion);
    await this.settings.assertAllowed(id.kind, 'password');
    this.limit(req, id);
    // Before the code is spent: a weak password must not burn it. Depends only on the request, not on the account.
    validatePassword(this.passwords, parsed.newPassword, [id.value]);

    const ctx = ctxOf(req);
    await verifyUniform(this.otp, this.audit, { ...id, purpose: 'reset', code: parsed.code }, ctx);
    // A code only exists for an active, verified account with a password; re-check (it may have changed since).
    const account = await this.lookup(id);
    if (!account || account.status !== 'active' || !account.verified) throw new AuthError('invalid_code', 401);
    // Only now (the code proved possession): checking the customer's other identifiers earlier would reveal them.
    const customerIdentifiers = (await this.customers.findById(account.id))?.identifiers.map((i) => i.value) ?? [];
    validatePassword(this.passwords, parsed.newPassword, customerIdentifiers);

    await this.customers.setPassword(account.id, await this.passwords.hash(parsed.newPassword));
    await this.revoker.revokeAll(account.id);
    await this.audit.record({ type: 'customer.password_reset', ...ctx, meta: { customerId: account.id } });
    const customer = await this.customers.findById(account.id);
    if (customer) await this.hooks.after('afterPasswordChange', customer, { db: this.db, ...ctx, reason: 'reset' });
  }

  /**
   * 404 while the storefront is off; no-store; a browser (Origin header present) must be the site itself or an origin
   * allowed with customer scope (spec goal 14).
   */
  private async begin(req: Request, res: Response): Promise<void> {
    if (!this.cfg.storefront.enabled) throw new AuthError('not_found', 404, 'Not found');
    res.setHeader('Cache-Control', 'no-store');
    const raw = req.headers.origin;
    if (raw === undefined) return;
    const origin = Array.isArray(raw) ? raw[0] : raw;
    if (origin && (await this.cors.allows(origin, 'customer'))) return;
    assertSameOrigin(origin, this.cfg.publicUrl);
  }

  /** IP first; the identifier key is only created for an IP that is not limited (as customer sign-in). */
  private limit(req: Request, id: Id): void {
    const { loginPerEmail, loginPerIp } = this.cfg.rateLimit;
    const byIp = this.limiter.hit(`customer-reset:ip:${req.ip ?? 'unknown'}`, loginPerIp.limit, loginPerIp.windowSec);
    const byId = byIp.ok
      ? this.limiter.hit(`customer-reset:id:${id.kind}:${id.value}`, loginPerEmail.limit, loginPerEmail.windowSec)
      : { ok: true, retryAfterSec: 0 };
    if (byIp.ok && byId.ok) return;
    throw new AuthError('rate_limited', 429, 'Too many attempts', { retryAfterSec: Math.max(byIp.retryAfterSec, byId.retryAfterSec) });
  }

  /** One indexed query whether or not the identifier exists (same cost for known and unknown identifiers). */
  private async lookup(id: Id): Promise<{ id: string; status: string; hasPassword: boolean; verified: boolean } | undefined> {
    const row = await this.db
      .selectFrom('auth_customer_identifiers as i')
      .innerJoin('auth_customers as c', 'c.id', 'i.customer_id')
      .select(['c.id', 'c.status', 'c.password_hash', 'i.verified_at'])
      .where('i.kind', '=', id.kind)
      .where('i.value', '=', id.value)
      .executeTakeFirst();
    if (!row) return undefined;
    return { id: row.id, status: row.status, hasPassword: row.password_hash !== null, verified: row.verified_at !== null };
  }
}
