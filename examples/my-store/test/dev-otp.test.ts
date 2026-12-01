import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { ConsoleOtpSender, FixedOtpGenerator } from '@opencloudcms/core';
import { devStorefront } from '../src/dev-otp';

describe('my-store dev OTP opt-in', () => {
  it('off by default: storefront disabled, no fake OTP', () => {
    expect(devStorefront({})).toEqual({ auth: { storefront: { enabled: false } }, otp: undefined });
    expect(devStorefront({ OPENCLOUDCMS_DEV_OTP: '0' }).otp).toBeUndefined();
    expect(devStorefront({ OPENCLOUDCMS_DEV_OTP: 'true' }).otp).toBeUndefined();
  });

  it('OPENCLOUDCMS_DEV_OTP=1 enables the storefront with the fixed code and console senders', () => {
    const r = devStorefront({ OPENCLOUDCMS_DEV_OTP: '1' });
    expect(r.auth).toEqual({ storefront: { enabled: true } });
    expect(r.otp?.generator).toBeInstanceOf(FixedOtpGenerator);
    expect(r.otp?.senders?.sms).toBeInstanceOf(ConsoleOtpSender);
    expect(r.otp?.senders?.email).toBeInstanceOf(ConsoleOtpSender);
  });

  it('never with NODE_ENV=production, even when opted in', () => {
    expect(devStorefront({ OPENCLOUDCMS_DEV_OTP: '1', NODE_ENV: 'production' })).toEqual({
      auth: { storefront: { enabled: false } },
      otp: undefined,
    });
  });
});
