import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { OAUTH2_CONFIG, OAUTH2_ENV } from '../constants';
import type { OAuth2Config } from '../config/schema';
import { SignInSettingsService, defaultSignInMethods } from '../customers/sign-in-settings.service';
import type { IdentifierKind } from '../customers/identifier';
import { assertOtpProductionReady } from './otp-guard';
import { OTP_OPTIONS, type OtpOptions } from './otp.types';

/** Refuses to boot a production app whose enabled customer sign-in kinds cannot deliver OTP codes safely. */
@Injectable()
export class StorefrontBootCheck implements OnModuleInit {
  constructor(
    @Inject(OAUTH2_ENV) private readonly env: NodeJS.ProcessEnv,
    @Inject(OAUTH2_CONFIG) private readonly cfg: OAuth2Config,
    @Inject(OTP_OPTIONS) private readonly otp: OtpOptions,
    @Inject(SignInSettingsService) private readonly settings: SignInSettingsService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.env.NODE_ENV !== 'production' || !this.cfg.storefront.enabled) return;
    // Any read failure (e.g. the table is not migrated yet) falls back to the defaults: every kind on is the strictest check.
    // Runs before core has migrated a fresh database, so the settings table may not exist yet: then the defaults
    // (every kind on) apply, which is also the strictest check.
    const methods = await this.settings.get().catch(() => defaultSignInMethods());
    const kinds = (Object.keys(methods) as IdentifierKind[]).filter((k) => methods[k].enabled);
    assertOtpProductionReady(this.env, this.cfg.storefront.enabled, this.otp, kinds);
  }
}
