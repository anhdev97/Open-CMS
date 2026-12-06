import { ConfigError } from '../errors';
import type { IdentifierKind } from '../customers/identifier';
import { ConsoleOtpSender, FixedOtpGenerator, type OtpChannel, type OtpOptions } from './otp.types';

const CHANNEL_OF: Record<IdentifierKind, OtpChannel> = { email: 'email', phone: 'sms' };

/**
 * Production boot check: the generator must not be a `FixedOtpGenerator`, and every enabled kind's channel needs a
 * real (non-Console) sender. Never throws outside production or with the storefront disabled.
 */
export function assertOtpProductionReady(
  env: NodeJS.ProcessEnv,
  storefrontEnabled: boolean,
  opts: OtpOptions,
  enabledKinds: IdentifierKind[],
): void {
  if (env.NODE_ENV !== 'production' || !storefrontEnabled) return;
  if (opts.generator instanceof FixedOtpGenerator) {
    throw new ConfigError('OTP: FixedOtpGenerator must not be used in production; use RandomOtpGenerator');
  }
  for (const kind of enabledKinds) {
    const channel = CHANNEL_OF[kind];
    const sender = opts.senders?.[channel];
    if (!sender) throw new ConfigError(`OTP: the ${channel} channel has no sender (required in production because ${kind} sign-in is enabled)`);
    if (sender instanceof ConsoleOtpSender) {
      throw new ConfigError(`OTP: the ${channel} channel uses ConsoleOtpSender, which is not allowed in production`);
    }
  }
}
