import { randomInt } from 'node:crypto';
import { Logger } from '@nestjs/common';

export type OtpPurpose = 'login' | 'reset' | 'verify';
export type OtpChannel = 'sms' | 'email';

export interface OtpGenerator {
  generate(): string;
}

export interface OtpMessage {
  channel: OtpChannel;
  to: string;
  code: string;
  purpose: OtpPurpose;
  locale?: string;
}

export interface OtpSender {
  send(m: OtpMessage): Promise<void>;
}

export interface OtpOptions {
  generator?: OtpGenerator;
  senders?: Partial<Record<OtpChannel, OtpSender>>;
}

/** DI token for the resolved `OtpOptions` (defaults filled in by the module). */
export const OTP_OPTIONS = Symbol('OTP_OPTIONS');

/** 6 random digits (zero-padded). */
export class RandomOtpGenerator implements OtpGenerator {
  generate(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }
}

/** Always the same code. Development / tests only; refused in production by `assertOtpProductionReady`. */
export class FixedOtpGenerator implements OtpGenerator {
  constructor(private readonly code: string) {}
  generate(): string {
    return this.code;
  }
}

/** Logs the recipient and the code. Development only; refused in production for enabled kinds. */
export class ConsoleOtpSender implements OtpSender {
  private readonly logger = new Logger('OtpSender');
  async send(m: OtpMessage): Promise<void> {
    this.logger.log(`OTP (${m.purpose}) via ${m.channel} to ${m.to}: ${m.code}`);
  }
}
