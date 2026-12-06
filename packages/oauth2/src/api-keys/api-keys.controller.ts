import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { RATE_LIMITER } from '../constants';
import { AuthError } from '../errors';
import { CurrentUser, RequirePermission, type RequestUser } from '../guard/current-user.decorator';
import { isPermission, type Permission } from '../permissions';
import type { RateLimiter } from '../security/rate-limiter';
import { parseBody } from '../security/validate';
import { ApiKeyService, type ApiKey } from './api-key.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Params that are not UUIDs can never match a row: answer 404 instead of a Postgres cast error (500). */
function uuid(value: string, what = 'API key'): string {
  if (!UUID.test(value)) throw new AuthError('not_found', 404, `${what} not found`);
  return value;
}

/** Spec 2026-12-06 Part 2: 10 creates per hour per user. */
const CREATE_LIMIT = 10;
const CREATE_WINDOW_SEC = 3600;

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    permissions: z
      .array(z.string().refine(isPermission, { message: 'unknown permission' }))
      .max(200)
      .transform((ps) => [...new Set(ps)] as Permission[])
      .nullable()
      .optional(),
    allowPublish: z.boolean().optional(),
    allowDelete: z.boolean().optional(),
    expiresInDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365), z.null()]).optional(),
  })
  .strict();

/** A key as the API shows it to its owner: never the secret, its hash or the token. */
export type ApiKeyView = Omit<ApiKey, 'userId'>;
const view = (k: ApiKey): ApiKeyView => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  permissions: k.permissions,
  allowPublish: k.allowPublish,
  allowDelete: k.allowDelete,
  expiresAt: k.expiresAt,
  lastUsedAt: k.lastUsedAt,
  createdAt: k.createdAt,
  revokedAt: k.revokedAt,
});

const actorMeta = (req: Request) => {
  const ua = req.headers['user-agent'];
  return { ip: req.ip, userAgent: Array.isArray(ua) ? ua[0] : ua };
};

/**
 * The signed-in user's own API keys. Session only: there is no `@ApiKeyAuth()` here, so an API key never manages keys.
 */
@Controller('api/auth/api-keys')
export class ApiKeysController {
  constructor(
    @Inject(ApiKeyService) private readonly keys: ApiKeyService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  @Get()
  async list(@CurrentUser() user: RequestUser, @Res({ passthrough: true }) res: Response): Promise<{ data: ApiKeyView[] }> {
    res.setHeader('Cache-Control', 'no-store');
    return { data: (await this.keys.listForUser(user.id)).map(view) };
  }

  /** `201 { ...key, token }`: the only time the token is shown. */
  @Post()
  @HttpCode(201)
  async create(
    @Body() body: unknown,
    @CurrentUser() user: RequestUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiKeyView & { token: string }> {
    res.setHeader('Cache-Control', 'no-store');
    const input = parseBody(createSchema, body);
    const hit = this.limiter.hit(`api-key-create:${user.id}`, CREATE_LIMIT, CREATE_WINDOW_SEC);
    if (!hit.ok) throw new AuthError('rate_limited', 429, 'Too many API keys created', { retryAfterSec: hit.retryAfterSec });
    const { token, ...key } = await this.keys.create(user.id, input, user.permissions, actorMeta(req));
    return { ...view(key), token };
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Param('id') rawId: string, @CurrentUser() user: RequestUser, @Res({ passthrough: true }) res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.keys.revoke(uuid(rawId), { actorId: user.id, ownerId: user.id });
  }
}

/** Everyone's API keys (`settings.users`). Session only. */
@RequirePermission('settings.users')
@Controller('api/admin/api-keys')
export class AdminApiKeysController {
  constructor(@Inject(ApiKeyService) private readonly keys: ApiKeyService) {}

  @Get()
  async list(@Res({ passthrough: true }) res: Response): Promise<{ data: (ApiKeyView & { userId: string; userEmail: string })[] }> {
    res.setHeader('Cache-Control', 'no-store');
    const all = await this.keys.listAll();
    return { data: all.map((k) => ({ ...view(k), userId: k.userId, userEmail: k.userEmail })) };
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Param('id') rawId: string, @CurrentUser() user: RequestUser, @Res({ passthrough: true }) res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.keys.revoke(uuid(rawId), { actorId: user.id });
  }
}

/** `DELETE /api/admin/users/:id/api-keys`: revoke every live key of a user (`settings.users`). Session only. */
@RequirePermission('settings.users')
@Controller('api/admin/users')
export class AdminUserApiKeysController {
  constructor(@Inject(ApiKeyService) private readonly keys: ApiKeyService) {}

  @Delete(':id/api-keys')
  @HttpCode(200)
  async revokeAll(
    @Param('id') rawId: string,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ revoked: number }> {
    res.setHeader('Cache-Control', 'no-store');
    return { revoked: await this.keys.revokeAllForUser(uuid(rawId, 'User'), undefined, { actorId: user.id, reason: 'admin_revoke_all' }) };
  }
}
