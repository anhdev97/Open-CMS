import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { AuditService } from '../audit/audit.service';
import { OAUTH2_DB, OAUTH2_ENV } from '../constants';
import type { AuthTables } from '../db/types';
import { AuthError } from '../errors';
import { ConsoleOtpSender, OTP_OPTIONS, type OtpChannel, type OtpOptions } from '../otp/otp.types';
import type { IdentifierKind } from './identifier';

export type SignInMethods = Record<IdentifierKind, { enabled: boolean; otp: boolean; password: boolean }>;

const KINDS: IdentifierKind[] = ['email', 'phone'];
const CHANNEL_OF: Record<IdentifierKind, OtpChannel> = { email: 'email', phone: 'sms' };
const CACHE_MS = 30_000;

export const defaultSignInMethods = (): SignInMethods => ({
  email: { enabled: true, otp: true, password: true },
  phone: { enabled: true, otp: true, password: true },
});

const usable = (m: SignInMethods[IdentifierKind]): boolean => m.enabled && (m.otp || m.password);

/** Admin-configured customer sign-in methods (single row `id = 1`; defaults when absent). Cached 30 s per instance. */
@Injectable()
export class SignInSettingsService {
  private cache?: { at: number; methods: SignInMethods };

  constructor(
    @Inject(OAUTH2_DB) private readonly db: Kysely<AuthTables>,
    @Inject(OTP_OPTIONS) private readonly otp: OtpOptions,
    @Inject(OAUTH2_ENV) private readonly env: NodeJS.ProcessEnv,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async get(): Promise<SignInMethods> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.methods;
    const row = await this.db.selectFrom('auth_customer_settings').select('methods').where('id', '=', 1).executeTakeFirst();
    const methods = row ? (row.methods as SignInMethods) : defaultSignInMethods();
    this.cache = { at: Date.now(), methods };
    return methods;
  }

  async assertAllowed(kind: IdentifierKind, method: 'otp' | 'password'): Promise<void> {
    const m = (await this.get())[kind];
    if (!m.enabled) throw new AuthError('identifier_kind_disabled', 422, `${kind} sign-in is disabled`);
    if (!m[method]) throw new AuthError('method_disabled', 422, `${method} sign-in is disabled for ${kind}`);
  }

  /** The kind is on (whatever its methods): adding an identifier of a kind that is off → 422 identifier_kind_disabled. */
  async assertKindEnabled(kind: IdentifierKind): Promise<void> {
    if (!(await this.get())[kind].enabled) throw new AuthError('identifier_kind_disabled', 422, `${kind} sign-in is disabled`);
  }

  async put(methods: SignInMethods, actorId: string, meta: { ip?: string; userAgent?: string } = {}): Promise<SignInMethods> {
    if (!KINDS.some((k) => usable(methods[k]))) {
      throw new AuthError('no_sign_in_method', 422, 'At least one identifier kind with one sign-in method must stay enabled');
    }
    if (this.env.NODE_ENV === 'production') {
      for (const kind of KINDS) {
        if (!methods[kind].enabled) continue;
        const channel = CHANNEL_OF[kind];
        const sender = this.otp.senders?.[channel];
        if (!sender || sender instanceof ConsoleOtpSender) {
          throw new AuthError('otp_sender_missing', 409, `The ${channel} channel has no production OTP sender, so ${kind} sign-in cannot be enabled`);
        }
      }
    }
    const before = await this.readFresh();
    const json = JSON.stringify(methods);
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('auth_customer_settings')
        .values({ id: 1, methods: json, updated_by: actorId })
        .onConflict((oc) => oc.column('id').doUpdateSet({ methods: json, updated_by: actorId, updated_at: new Date() }))
        .execute();
      await this.audit.record(
        { type: 'customer_auth.settings_update', actorId, ip: meta.ip, userAgent: meta.userAgent, meta: { before, after: methods } },
        trx,
      );
    });
    this.cache = { at: Date.now(), methods };
    return methods;
  }

  private async readFresh(): Promise<SignInMethods> {
    const row = await this.db.selectFrom('auth_customer_settings').select('methods').where('id', '=', 1).executeTakeFirst();
    return row ? (row.methods as SignInMethods) : defaultSignInMethods();
  }

  /**
   * Active customers left without any identifier whose kind is enabled with at least one method on.
   * Disabled customers are not counted (they cannot sign in anyway).
   */
  async affectedCustomers(methods: SignInMethods): Promise<number> {
    const kinds = KINDS.filter((k) => usable(methods[k]));
    let q = this.db.selectFrom('auth_customers as c').select((eb) => eb.fn.countAll<string>().as('n')).where('c.status', '=', 'active');
    if (kinds.length > 0) {
      q = q.where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom('auth_customer_identifiers as i').select('i.id').whereRef('i.customer_id', '=', 'c.id').where('i.kind', 'in', kinds),
          ),
        ),
      );
    }
    return Number((await q.executeTakeFirstOrThrow()).n);
  }
}
