import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { AUTH_HOOKS } from '../constants';
import { AuthError } from '../errors';
import type { Customer } from './customer.service';
import type { IdentifierKind } from './identifier';

export interface AuthHookContext {
  db: Kysely<any>;
  ip?: string;
  userAgent?: string;
}

export interface SignUpInput {
  identifier: { kind: IdentifierKind; value: string };
  name?: string;
}

export interface AuthHooks {
  /** May return a (partial) replacement input; throw `AuthHookError` to reject the sign-up. */
  beforeSignUp?(input: SignUpInput, ctx: AuthHookContext): unknown;
  afterSignUp?(customer: Customer, ctx: AuthHookContext): unknown;
  afterSignIn?(customer: Customer, ctx: AuthHookContext & { method: 'otp' | 'password'; clientId: string }): unknown;
  afterSignOut?(customer: Customer, ctx: AuthHookContext & { clientId: string }): unknown;
  afterPasswordChange?(customer: Customer, ctx: AuthHookContext & { reason: 'set' | 'change' | 'reset' }): unknown;
}

export const defineAuthHooks = (h: AuthHooks): AuthHooks => h;

/** Thrown from `beforeSignUp` to reject; surfaces as `AuthError(code, 422, message)`. */
export class AuthHookError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'AuthHookError';
  }
}

type AfterName = Exclude<keyof AuthHooks, 'beforeSignUp'>;

@Injectable()
export class AuthHookRunner {
  private readonly logger = new Logger('AuthHooks');

  constructor(@Inject(AUTH_HOOKS) private readonly hooks: AuthHooks[]) {}

  /** Runs each `beforeSignUp` in order; a returned object is merged into the input seen by the next hook. */
  async beforeSignUp(input: SignUpInput, ctx: AuthHookContext): Promise<SignUpInput> {
    let cur = input;
    for (const h of this.hooks) {
      if (!h.beforeSignUp) continue;
      try {
        const out = await h.beforeSignUp(cur, ctx);
        if (out && typeof out === 'object') {
          const o = out as Partial<SignUpInput>;
          cur = { ...cur, ...o, identifier: o.identifier ? { ...cur.identifier, ...o.identifier } : cur.identifier };
        }
      } catch (e) {
        if (e instanceof AuthHookError) throw new AuthError(e.code as never, 422, e.message);
        throw e;
      }
    }
    return cur;
  }

  /** Runs every hook's `name` in order; failures are logged, never thrown. */
  async after<N extends AfterName>(name: N, ...args: Parameters<NonNullable<AuthHooks[N]>>): Promise<void> {
    for (const h of this.hooks) {
      const fn = h[name] as ((...a: unknown[]) => unknown) | undefined;
      if (!fn) continue;
      try {
        await fn.apply(h, args);
      } catch (e) {
        this.logger.error(`${name} hook failed: ${e instanceof Error ? e.message : String(e)}`, e instanceof Error ? e.stack : undefined);
      }
    }
  }
}
