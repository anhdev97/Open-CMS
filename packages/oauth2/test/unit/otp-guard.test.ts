import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/errors';
import { assertOtpProductionReady } from '../../src/otp/otp-guard';
import { ConsoleOtpSender, FixedOtpGenerator, RandomOtpGenerator, type OtpOptions } from '../../src/otp/otp.types';

const prod = { NODE_ENV: 'production' };
const real = { send: async () => {} };
const good: OtpOptions = { generator: new RandomOtpGenerator(), senders: { sms: real, email: real } };

describe('assertOtpProductionReady', () => {
  it('passes with a random generator and real senders', () => {
    expect(() => assertOtpProductionReady(prod, true, good, ['email', 'phone'])).not.toThrow();
  });
  it('production + FixedOtpGenerator throws', () => {
    expect(() => assertOtpProductionReady(prod, true, { ...good, generator: new FixedOtpGenerator('123456') }, ['email'])).toThrow(ConfigError);
  });
  it('production + enabled phone without sms sender throws, naming sms', () => {
    expect(() => assertOtpProductionReady(prod, true, { generator: good.generator, senders: { email: real } }, ['email', 'phone'])).toThrow(/sms/);
  });
  it('production + ConsoleOtpSender on an enabled channel throws', () => {
    const opts = { ...good, senders: { sms: real, email: new ConsoleOtpSender() } };
    expect(() => assertOtpProductionReady(prod, true, opts, ['email'])).toThrow(/email.*ConsoleOtpSender/);
  });
  it('disabled kinds are not checked', () => {
    expect(() => assertOtpProductionReady(prod, true, { generator: good.generator, senders: { email: real } }, ['email'])).not.toThrow();
  });
  it('non-production or storefront disabled never throws', () => {
    const bad: OtpOptions = { generator: new FixedOtpGenerator('1'), senders: {} };
    expect(() => assertOtpProductionReady({ NODE_ENV: 'development' }, true, bad, ['email', 'phone'])).not.toThrow();
    expect(() => assertOtpProductionReady({}, true, bad, ['email', 'phone'])).not.toThrow();
    expect(() => assertOtpProductionReady(prod, false, bad, ['email', 'phone'])).not.toThrow();
  });
});
