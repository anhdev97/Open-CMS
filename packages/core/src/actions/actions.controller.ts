import { Body, Controller, Get, Inject, Logger, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Kysely } from 'kysely';
import { CustomerAuthenticator, OAUTH2_CONFIG, Public, RATE_LIMITER, type OAuth2Config, type RateLimiter } from '@opencloudcms/oauth2';
import { PAGE_API_ID } from '@opencloudcms/schema';
import { EntriesService } from '../entries.service';
import { OPENCLOUDCMS_DB, OPENCLOUDCMS_OPTIONS, type HookActor, type ResolvedOpenCloudCmsOptions } from '../options';
import { PrivateEntriesService, type PrivateEntryCallOptions } from '../private-entries.service';
import { ActionError } from './action-error';
import { ACTION_NAME_RE, type ActionContext, type ActionDefinition } from './define';
import { isUuid, type ParamIssue } from './params';
import { ActionsRegistry, type ActionManifest } from './registry.service';

/** Largest serialized `result` an action may return (bytes of its JSON). */
export const ACTION_RESULT_MAX_BYTES = 65_536;

type ErrorBody = { error: { code: string; message: string; issues?: ParamIssue[] }; signIn?: string };
type Answer = { ok: true; result: unknown } | ErrorBody;

const first = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `EntriesService` whose writes report `actor` to entry hooks unless the call names one. */
function entriesAs(svc: EntriesService, actor: HookActor): EntriesService {
  const bound = Object.create(svc) as EntriesService;
  bound.create = (apiId, body, locale, opts = {}) => svc.create(apiId, body, locale, { ...opts, actor: opts.actor ?? actor });
  bound.update = (apiId, documentId, body, locale, user, opts) =>
    svc.update(apiId, documentId, body, locale, user, { ...opts, actor: opts?.actor ?? actor });
  bound.remove = (apiId, documentId, opts = {}) => svc.remove(apiId, documentId, { ...opts, actor: opts.actor ?? actor });
  return bound;
}

/** `PrivateEntriesService` whose writes run on behalf of `customer` unless the call names a customer or user. */
function privateAs(svc: PrivateEntriesService, customer: { id: string } | null): PrivateEntriesService {
  if (!customer) return svc;
  const withCustomer = (opts: PrivateEntryCallOptions = {}): PrivateEntryCallOptions =>
    opts.customer || opts.user ? opts : { ...opts, customer: { id: customer.id } };
  const bound = Object.create(svc) as PrivateEntriesService;
  bound.create = (apiId, data, opts) => svc.create(apiId, data, withCustomer(opts));
  bound.update = (apiId, documentId, data, opts) => svc.update(apiId, documentId, data, withCustomer(opts));
  bound.remove = (apiId, documentId, opts) => svc.remove(apiId, documentId, withCustomer(opts));
  return bound;
}

/**
 * Page actions (spec goals 3–4). `@Public()`: the admin guard never runs here and an admin session never counts;
 * the customer is resolved from `oc_customer` (Origin-checked on this POST) or a customer bearer token.
 * Order: unknown action → customer → requireCustomer → rate limit → validate id/page/params/input → run.
 */
@Public()
@Controller('api/actions')
export class ActionsController {
  private readonly logger = new Logger('OpenCloudCms');

  constructor(
    @Inject(ActionsRegistry) private readonly registry: ActionsRegistry,
    @Inject(CustomerAuthenticator) private readonly customers: CustomerAuthenticator,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(OAUTH2_CONFIG) private readonly authConfig: OAuth2Config,
    @Inject(OPENCLOUDCMS_OPTIONS) private readonly options: ResolvedOpenCloudCmsOptions,
    @Inject(OPENCLOUDCMS_DB) private readonly db: Kysely<any>,
    @Inject(EntriesService) private readonly entries: EntriesService,
    @Inject(PrivateEntriesService) private readonly privateEntries: PrivateEntriesService,
  ) {}

  @Get('manifest')
  manifest(@Res({ passthrough: true }) res: Response): ActionManifest {
    res.setHeader('Cache-Control', 'public, max-age=60');
    return this.registry.manifest();
  }

  /** Answers with `res` itself: Nest would replace the status of a returned body with the route's 200. */
  @Post(':name')
  async run(@Param('name') name: string, @Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    const { status, body: out } = await this.execute(name, body, req, res);
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json(out);
  }

  private async execute(name: string, body: unknown, req: Request, res: Response): Promise<{ status: number; body: Answer }> {
    const fail = (
      status: number,
      code: string,
      message: string,
      extra: { issues?: ParamIssue[]; signIn?: string } = {},
    ): { status: number; body: ErrorBody } => ({
      status,
      body: {
        error: { code, message, ...(extra.issues ? { issues: extra.issues } : {}) },
        ...(extra.signIn ? { signIn: extra.signIn } : {}),
      },
    });

    const action = ACTION_NAME_RE.test(name) ? this.registry.get(name) : undefined;
    if (!action) return fail(404, 'unknown_action', 'Unknown action');

    // Undefined for no / an expired credential; a cookie POST from a foreign Origin throws 403 (rendered by the filter).
    const found = await this.customers.tryAuthenticate(req, res);
    const customer = found ? { id: found.id } : null;
    if (action.requireCustomer && !customer) {
      return fail(401, 'unauthenticated', 'Sign in to continue', { signIn: this.authConfig.storefront.loginPath });
    }

    const ip = req.ip ?? 'unknown';
    const limited = this.rateLimit(action, ip, customer);
    if (limited) {
      res.setHeader('Retry-After', String(limited));
      return fail(429, 'rate_limited', 'Too many attempts');
    }

    const b = isObject(body) ? body : {};
    const issues: ParamIssue[] = [];
    if (!isUuid(b.id)) issues.push({ path: ['id'], message: 'Expected a UUID' });
    const pageIn = b.page;
    if (pageIn !== undefined && pageIn !== null && (!isObject(pageIn) || !isUuid(pageIn.documentId))) {
      issues.push({ path: ['page', 'documentId'], message: 'Expected a page id' });
    }
    const params = await this.registry.validateParams(action, b.params);
    issues.push(...params.issues);
    const input = this.validateInput(action, b.input);
    issues.push(...input.issues);
    if (!isObject(body)) issues.unshift({ path: [], message: 'Expected a JSON object' });
    if (issues.length) return fail(422, 'validation_failed', 'Invalid request', { issues });

    const page = isObject(pageIn) ? pageIn : undefined;
    const locale = this.localeOf(page?.locale);
    const ctx: ActionContext = {
      customer,
      locale,
      ip,
      userAgent: first(req.headers['user-agent']),
      db: this.db,
      entries: entriesAs(this.entries, customer ? { kind: 'customer', id: customer.id } : { kind: 'system' }),
      private: privateAs(this.privateEntries, customer),
      page: page ? await this.pageOf(page.documentId as string, locale) : null,
      requestId: (b.id as string).toLowerCase(),
    };

    let result: unknown;
    try {
      result = await action.run({ params: params.values, input: input.value }, ctx);
    } catch (e) {
      if (e instanceof ActionError) {
        return fail(422, e.code, e.message, Array.isArray(e.issues) ? { issues: e.issues } : {});
      }
      this.logger.error(`Action "${action.name}" failed: ${(e as Error)?.stack ?? String(e)}`);
      return fail(500, 'action_failed', 'The action failed');
    }

    let json: string;
    try {
      json = JSON.stringify(result === undefined ? null : result);
    } catch (e) {
      this.logger.error(`Action "${action.name}" returned a result that is not JSON-serializable: ${(e as Error)?.name ?? 'Error'}`);
      return fail(500, 'action_failed', 'The action failed');
    }
    if (Buffer.byteLength(json, 'utf8') > ACTION_RESULT_MAX_BYTES) {
      this.logger.error(`Action "${action.name}" returned more than ${ACTION_RESULT_MAX_BYTES} bytes`);
      return fail(500, 'action_failed', 'The action failed');
    }
    // What is sent is exactly what was measured (toJSON already applied).
    return { status: 200, body: { ok: true, result: JSON.parse(json) } };
  }

  /** Seconds to wait when a limit is hit, else 0. IP first; the customer key only counts when the IP passed. */
  private rateLimit(action: ActionDefinition, ip: string, customer: { id: string } | null): number {
    const rl = action.rateLimit;
    if (!rl) return 0;
    if (rl.perIp !== undefined) {
      const r = this.limiter.hit(`action:${action.name}:ip:${ip}`, rl.perIp, rl.windowSec);
      if (!r.ok) return r.retryAfterSec;
    }
    if (rl.perCustomer !== undefined && customer) {
      const r = this.limiter.hit(`action:${action.name}:cust:${customer.id}`, rl.perCustomer, rl.windowSec);
      if (!r.ok) return r.retryAfterSec;
    }
    return 0;
  }

  private validateInput(action: ActionDefinition, raw: unknown): { value: unknown; issues: ParamIssue[] } {
    if (!action.input) {
      const empty = raw === undefined || raw === null || (isObject(raw) && Object.keys(raw).length === 0);
      return empty ? { value: undefined, issues: [] } : { value: undefined, issues: [{ path: ['input'], message: 'This action takes no input' }] };
    }
    const r = action.input.safeParse(raw ?? {});
    if (r.success) return { value: r.data, issues: [] };
    return {
      value: undefined,
      issues: r.error.issues.map((i) => ({ path: ['input', ...i.path], message: i.message })),
    };
  }

  private localeOf(requested: unknown): string {
    const { locales, defaultLocale } = this.options.config;
    return typeof requested === 'string' && (locales as string[]).includes(requested) ? requested : defaultLocale;
  }

  /** The published page (any kind) with that id, else null. Base pages and detail templates have no path: ''. */
  private async pageOf(documentId: string, locale: string): Promise<ActionContext['page']> {
    try {
      const { data } = await this.entries.get(PAGE_API_ID, documentId, 'published', locale);
      return { documentId: data.documentId as string, path: typeof data.path === 'string' ? data.path : '' };
    } catch (e) {
      if (e instanceof NotFoundException) return null;
      throw e;
    }
  }
}
