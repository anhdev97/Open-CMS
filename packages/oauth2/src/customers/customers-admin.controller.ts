import { Body, Controller, Get, Inject, Param, Patch, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthError } from '../errors';
import { CurrentUser, RequirePermission, type RequestUser } from '../guard/current-user.decorator';
import { parseBody } from '../security/validate';
import { CustomerSessionsRevoker } from './customer-sessions.revoker';
import { CustomerService, type Customer } from './customer.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Params that are not UUIDs can never match a row: answer 404 instead of a Postgres cast error (500). */
function uuid(value: string): string {
  if (!UUID.test(value)) throw new AuthError('not_found', 404, 'Customer not found');
  return value;
}

const listSchema = z.object({
  q: z.string().max(320).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const patchSchema = z
  .object({
    status: z.enum(['active', 'disabled']).optional(),
    name: z.string().nullable().transform((v) => (v === null ? null : v.trim() || null)).pipe(z.string().max(255).nullable()).optional(),
  })
  .strict()
  .refine((v) => v.status !== undefined || v.name !== undefined, { message: 'status or name is required' });

@Controller('api/admin/customers')
export class CustomersAdminController {
  constructor(
    @Inject(CustomerService) private readonly customers: CustomerService,
    @Inject(CustomerSessionsRevoker) private readonly revoker: CustomerSessionsRevoker,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('customers.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: Customer[]; meta: { total: number; limit: number; offset: number } }> {
    res.setHeader('Cache-Control', 'no-store');
    const { q, limit, offset } = parseBody(listSchema, query);
    const { items, total } = await this.customers.list({ q, limit, offset });
    return { data: items, meta: { total, limit, offset } };
  }

  @Get(':id')
  @RequirePermission('customers.read')
  async get(@Param('id') rawId: string, @Res({ passthrough: true }) res: Response): Promise<Customer> {
    res.setHeader('Cache-Control', 'no-store');
    const c = await this.customers.findById(uuid(rawId));
    if (!c) throw new AuthError('not_found', 404, 'Customer not found');
    return c;
  }

  @Patch(':id')
  @RequirePermission('customers.manage')
  async update(
    @Param('id') rawId: string,
    @Body() body: unknown,
    @CurrentUser() actor: RequestUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Customer> {
    res.setHeader('Cache-Control', 'no-store');
    const id = uuid(rawId);
    const input = parseBody(patchSchema, body);
    const before = await this.customers.findById(id);
    if (!before) throw new AuthError('not_found', 404, 'Customer not found');
    if (input.name !== undefined) await this.customers.setName(id, input.name);
    if (input.status !== undefined) {
      await this.customers.setStatus(id, input.status);
      if (input.status === 'disabled') await this.revoker.revokeAll(id);
    }
    const ua = req.headers['user-agent'];
    await this.audit.record({
      type: 'customer.update',
      actorId: actor.id,
      ip: req.ip,
      userAgent: Array.isArray(ua) ? ua[0] : ua,
      meta: {
        customerId: id,
        ...(input.name !== undefined ? { name: { from: before.name, to: input.name } } : {}),
        ...(input.status !== undefined ? { status: { from: before.status, to: input.status } } : {}),
      },
    });
    return (await this.customers.findById(id))!;
  }
}
