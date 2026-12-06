import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { OAuth2Config } from '../config/schema';
import { OAUTH2_CONFIG } from '../constants';
import { AuthError } from '../errors';
import { CurrentUser, RequirePermission, type RequestUser } from '../guard/current-user.decorator';
import { Public } from '../guard/public.decorator';
import { parseBody } from '../security/validate';
import { SignInSettingsService, type SignInMethods } from './sign-in-settings.service';

const kind = z.object({ enabled: z.boolean(), otp: z.boolean(), password: z.boolean() }).strict();
const bodySchema = z.object({ methods: z.object({ email: kind, phone: kind }).strict() }).strict();

@Controller('api/admin/customer-auth/settings')
@RequirePermission('settings.customer-auth')
export class CustomerAuthSettingsController {
  constructor(@Inject(SignInSettingsService) private readonly settings: SignInSettingsService) {}

  @Get()
  async read(@Res({ passthrough: true }) res: Response): Promise<{ methods: SignInMethods }> {
    res.setHeader('Cache-Control', 'no-store');
    return { methods: await this.settings.get() };
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<{ affectedCustomers: number }> {
    res.setHeader('Cache-Control', 'no-store');
    const { methods } = parseBody(bodySchema, body);
    return { affectedCustomers: await this.settings.affectedCustomers(methods) };
  }

  @Put()
  async write(
    @Body() body: unknown,
    @CurrentUser() actor: RequestUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ methods: SignInMethods }> {
    res.setHeader('Cache-Control', 'no-store');
    const { methods } = parseBody(bodySchema, body);
    const ua = req.headers['user-agent'];
    return { methods: await this.settings.put(methods, actor.id, { ip: req.ip, userAgent: Array.isArray(ua) ? ua[0] : ua }) };
  }
}

@Controller('api/customer/auth/methods')
export class CustomerAuthMethodsController {
  constructor(
    @Inject(SignInSettingsService) private readonly settings: SignInSettingsService,
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
  ) {}

  /** Anonymous: which methods the sign-in page may offer; a disabled kind is `null`. 404 while the storefront is off. */
  @Get()
  @Public()
  async methods(@Res({ passthrough: true }) res: Response): Promise<Record<'email' | 'phone', { otp: boolean; password: boolean } | null>> {
    res.setHeader('Cache-Control', 'no-store');
    if (!this.cfg.storefront.enabled) throw new AuthError('not_found', 404, 'Not found');
    const m = await this.settings.get();
    const view = (k: 'email' | 'phone') => (m[k].enabled ? { otp: m[k].otp, password: m[k].password } : null);
    return { email: view('email'), phone: view('phone') };
  }
}
