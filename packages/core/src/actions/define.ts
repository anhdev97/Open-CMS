import type { Kysely } from 'kysely';
import type { z } from 'zod';
import type { LocalizedText } from '@opencloudcms/schema';
import type { EntriesService } from '../entries.service';
import type { PrivateEntriesService } from '../private-entries.service';
import type { ParamsShape, ParamValues } from './params';

/** Action names: lowercase, digits and dashes, 2–48 characters, starting with a letter. */
export const ACTION_NAME_RE = /^[a-z][a-z0-9-]{1,47}$/;

/** Built-in actions (handled by the client runner / the customer auth routes); projects may not define them. */
export const RESERVED_ACTION_NAMES: readonly string[] = ['sign-in', 'sign-out', 'navigate-back'];

export interface ActionContext {
  /** The signed-in storefront customer (cookie `oc_customer` or a customer bearer token); never an admin. */
  customer: { id: string } | null;
  /** `page.locale` of the request when it is a configured locale, else the default locale. */
  locale: string;
  ip: string;
  userAgent?: string;
  db: Kysely<any>;
  /** Writes (`create`, `update`, `remove`) report the customer (or `system`) to entry hooks as `ctx.actor`. */
  entries: EntriesService;
  /**
   * Writes (`create`, `update`, `remove`) run on behalf of the customer, when there is one. Reads (`get`, `list`) are
   * NOT scoped to the customer: filter by the owner field yourself (e.g. `filter: { customer: ctx.customer.id }`)
   * before returning private entries.
   */
  private: PrivateEntriesService;
  /** The published page the trigger is on (`path` is '' for a detail template), or null when unknown. */
  page: { documentId: string; path: string } | null;
  /** The request's idempotency id (`id` of the body, a UUID made by the runner). */
  requestId: string;
}

export interface ActionRateLimit {
  perCustomer?: number;
  perIp?: number;
  windowSec: number;
}

type InputOf<I> = I extends z.ZodTypeAny ? z.infer<I> : undefined;

export interface ActionSpec<P extends ParamsShape | undefined, I extends z.ZodTypeAny | undefined> {
  label: LocalizedText;
  /** Set by the admin in the builder; re-validated on every call. Unknown keys are refused. */
  params?: P;
  /** Form data schema; omit for an action without a form. */
  input?: I;
  /** Default false. Without a customer session the call answers `401 unauthenticated`. */
  requireCustomer?: boolean;
  /** Default false. Whether the client runner may run it in draft preview. */
  previewSafe?: boolean;
  /**
   * Fixed-window limits per IP (`action:<name>:ip:<ip>`) and per signed-in customer (`action:<name>:cust:<id>`).
   * There is no default limit: set `perIp` for public write actions (`perCustomer` alone never limits anonymous callers).
   */
  rateLimit?: ActionRateLimit;
  run(args: { params: ParamValues<P>; input: InputOf<I> }, ctx: ActionContext): unknown | Promise<unknown>;
}

/** A defined action as the registry stores it (types erased). */
export interface ActionDefinition {
  readonly name: string;
  readonly label: LocalizedText;
  readonly params: ParamsShape;
  readonly input?: z.ZodTypeAny;
  readonly requireCustomer: boolean;
  readonly previewSafe: boolean;
  readonly rateLimit?: ActionRateLimit;
  readonly run: (args: { params: Record<string, unknown>; input: unknown }, ctx: ActionContext) => unknown;
}

const positiveInt = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n > 0;

/**
 * Server half of a page action (`src/actions/<name>.action.ts`), passed as `OpenCloudCmsModule.forRoot({ actions })`.
 * Runs through `POST /api/actions/:name`; described (without code) at `GET /api/actions/manifest`.
 */
export function defineAction<P extends ParamsShape | undefined = undefined, I extends z.ZodTypeAny | undefined = undefined>(
  name: string,
  def: ActionSpec<P, I>,
): ActionDefinition {
  if (typeof name !== 'string' || !ACTION_NAME_RE.test(name)) {
    throw new Error(`defineAction: invalid name "${String(name)}" (expected ${ACTION_NAME_RE})`);
  }
  if (!def || typeof def.run !== 'function') throw new Error(`defineAction("${name}"): run must be a function`);
  if (!def.label || typeof def.label['en-US'] !== 'string') throw new Error(`defineAction("${name}"): label needs an en-US text`);
  if (def.input !== undefined && typeof (def.input as { safeParse?: unknown }).safeParse !== 'function') {
    throw new Error(`defineAction("${name}"): input must be a zod schema`);
  }
  const rl = def.rateLimit;
  if (rl) {
    if (!positiveInt(rl.windowSec)) throw new Error(`defineAction("${name}"): rateLimit.windowSec must be a positive integer`);
    for (const k of ['perCustomer', 'perIp'] as const) {
      if (rl[k] !== undefined && !positiveInt(rl[k])) throw new Error(`defineAction("${name}"): rateLimit.${k} must be a positive integer`);
    }
  }
  const params = { ...(def.params ?? {}) } as ParamsShape;
  for (const [k, s] of Object.entries(params)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)) throw new Error(`defineAction("${name}"): invalid param name "${k}"`);
    if (!s || typeof s !== 'object' || typeof (s as { kind?: unknown }).kind !== 'string') {
      throw new Error(`defineAction("${name}"): param "${k}" must be made with p.*`);
    }
  }
  return Object.freeze({
    name,
    label: def.label,
    params,
    input: def.input,
    requireCustomer: def.requireCustomer === true,
    previewSafe: def.previewSafe === true,
    rateLimit: rl ? { ...rl } : undefined,
    run: def.run as ActionDefinition['run'],
  });
}
