import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthError } from '../errors';
import { CurrentUser, RequirePermission, type RequestUser } from '../guard/current-user.decorator';
import { parseBody } from '../security/validate';
import { CorsOriginsService, type CorsOrigin } from './cors-origins.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Params that are not UUIDs can never match a row: 404 instead of a Postgres cast error. */
function uuid(value: string): string {
  if (!UUID.test(value)) throw new AuthError('not_found', 404, 'CORS origin not found');
  return value;
}

// Origin and redirect URI rules (422 invalid_origin / invalid_redirect_uri) live in CorsOriginsService.
const fields = {
  origin: z.string().min(1).max(300),
  label: z.string().trim().max(200),
  allowContent: z.boolean(),
  allowCustomer: z.boolean(),
  redirectUris: z.array(z.string().min(1).max(2000)).max(50),
};

const createSchema = z
  .object({
    origin: fields.origin,
    label: fields.label.optional(),
    allowContent: fields.allowContent.optional(),
    allowCustomer: fields.allowCustomer.optional(),
    redirectUris: fields.redirectUris.optional(),
  })
  .strict();

const patchSchema = createSchema
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to change' });

/** Spec goal 14: allowed CORS origins and the web client's redirect URIs; everything needs `settings.cors`. */
@Controller('api/admin/cors-origins')
export class CorsOriginsController {
  constructor(@Inject(CorsOriginsService) private readonly origins: CorsOriginsService) {}

  @Get()
  @RequirePermission('settings.cors')
  async list(@Res({ passthrough: true }) res: Response): Promise<{ data: CorsOrigin[]; config: string[] }> {
    res.setHeader('Cache-Control', 'no-store');
    // `config`: origins from code config (`cors.origins`, content scope), read-only.
    return { data: await this.origins.list(), config: this.origins.config() };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('settings.cors')
  async create(
    @Body() body: unknown,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: CorsOrigin }> {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.origins.create(parseBody(createSchema, body), user.id) };
  }

  @Patch(':id')
  @RequirePermission('settings.cors')
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: CorsOrigin }> {
    res.setHeader('Cache-Control', 'no-store');
    const oid = uuid(id);
    return { data: await this.origins.update(oid, parseBody(patchSchema, body), user.id) };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('settings.cors')
  async remove(@Param('id') id: string, @CurrentUser() user: RequestUser, @Res({ passthrough: true }) res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.origins.remove(uuid(id), user.id);
  }
}
