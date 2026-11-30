import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { loadConfig } from '../../src/config/schema';
import { OtpService } from '../../src/otp/otp.service';
import { FixedOtpGenerator, type OtpMessage, type OtpOptions } from '../../src/otp/otp.types';
import { InMemoryRateLimiter, type RateLimiter } from '../../src/security/rate-limiter';
import { startTestDb } from '../support/db';

const env = { OPENCLOUDCMS_SECRET: randomBytes(32).toString('hex'), OPENCLOUDCMS_PUBLIC_URL: 'http://localhost:3000' };
const open: RateLimiter = { hit: () => ({ ok: true, retryAfterSec: 0 }) };
const tick = () => new Promise((r) => setTimeout(r, 30));

describe('OtpService', () => {
  let ctx: Awaited<ReturnType<typeof startTestDb>>;
  let sent: OtpMessage[];
  const make = (o: Partial<OtpOptions> = {}, limiter: RateLimiter = open, otpCfg = {}) => {
    const cfg = loadConfig(env, { storefront: { enabled: true, otp: otpCfg } });
    const opts: OtpOptions = {
      generator: new FixedOtpGenerator('123456'),
      senders: { email: { send: async (m) => void sent.push(m) }, sms: { send: async (m) => void sent.push(m) } },
      ...o,
    };
    return new OtpService(ctx.db, cfg, limiter, new AuditService(ctx.db), opts);
  };
  const id = { kind: 'email' as const, value: 'a@x.com', purpose: 'login' as const };
  const rows = () => ctx.db.selectFrom('auth_customer_otps').selectAll().orderBy('created_at').execute();

  beforeAll(async () => { ctx = await startTestDb(); });
  afterAll(() => ctx.stop());
  beforeEach(async () => {
    sent = [];
    await ctx.db.deleteFrom('auth_customer_otps').execute();
    await ctx.db.deleteFrom('auth_audit_events').execute();
  });

  it('request then verify with the right code passes, and sends in the background', async () => {
    const svc = make();
    expect(await svc.request({ ...id, deliver: true })).toEqual({ resendAfterSec: 60 });
    await tick();
    expect(sent).toEqual([{ channel: 'email', to: 'a@x.com', code: '123456', purpose: 'login' }]);
    await expect(svc.verify({ ...id, code: '123456' })).resolves.toBeUndefined();
    await expect(svc.verify({ ...id, code: '123456' })).rejects.toMatchObject({ code: 'invalid_code' });
  });

  it('phone goes to the sms channel', async () => {
    await make().request({ kind: 'phone', value: '+84912345678', purpose: 'login', deliver: true });
    await tick();
    expect(sent[0]).toMatchObject({ channel: 'sms', to: '+84912345678' });
  });

  it('stored code_hash is not the code', async () => {
    await make().request({ ...id, deliver: true });
    const [r] = await rows();
    expect(r!.code_hash).not.toContain('123456');
    expect(r!.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('wrong code -> invalid_code, 5th wrong -> code_expired, then even the right code fails', async () => {
    const svc = make();
    await svc.request({ ...id, deliver: true });
    for (let n = 1; n <= 4; n++) await expect(svc.verify({ ...id, code: '000000' })).rejects.toMatchObject({ code: 'invalid_code', status: 401 });
    await expect(svc.verify({ ...id, code: '000000' })).rejects.toMatchObject({ code: 'code_expired', status: 401 });
    await expect(svc.verify({ ...id, code: '123456' })).rejects.toMatchObject({ code: 'code_expired' });
    expect((await rows())[0]!.attempts).toBe(5);
  });

  it('wrong attempts are audited without the code', async () => {
    const svc = make();
    await svc.request({ ...id, deliver: true });
    await expect(svc.verify({ ...id, code: '999999' })).rejects.toBeTruthy();
    const ev = await ctx.db.selectFrom('auth_audit_events').selectAll().where('type', '=', 'customer.otp_failed').execute();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.meta).toEqual({ purpose: 'login', kind: 'email' });
    expect(JSON.stringify(ev[0])).not.toContain('999999');
  });

  it('concurrent verify consumes once', async () => {
    const svc = make();
    await svc.request({ ...id, deliver: true });
    const res = await Promise.allSettled([svc.verify({ ...id, code: '123456' }), svc.verify({ ...id, code: '123456' })]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('new code invalidates older', async () => {
    let n = 0;
    const gen = { generate: () => (++n === 1 ? '111111' : '222222') };
    const svc = make({ generator: gen });
    await svc.request({ ...id, deliver: true });
    await ctx.db.updateTable('auth_customer_otps').set({ created_at: new Date(Date.now() - 120_000) }).execute();
    await svc.request({ ...id, deliver: true });
    await expect(svc.verify({ ...id, code: '111111' })).rejects.toMatchObject({ code: 'invalid_code' });
    await expect(svc.verify({ ...id, code: '222222' })).resolves.toBeUndefined();
  });

  it('a code is bound to its purpose', async () => {
    const svc = make();
    await svc.request({ ...id, deliver: true });
    await expect(svc.verify({ ...id, purpose: 'reset', code: '123456' })).rejects.toMatchObject({ code: 'invalid_code' });
  });

  it('expired -> code_expired', async () => {
    const svc = make();
    await svc.request({ ...id, deliver: true });
    await ctx.db.updateTable('auth_customer_otps').set({ expires_at: new Date(Date.now() - 1000) }).execute();
    await expect(svc.verify({ ...id, code: '123456' })).rejects.toMatchObject({ code: 'code_expired', status: 401 });
  });

  it('deliver:false creates no row and calls no sender, same shape', async () => {
    const r = await make().request({ ...id, deliver: false });
    await tick();
    expect(r).toEqual({ resendAfterSec: 60 });
    expect(await rows()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('sender throwing: request resolves, audit customer.otp_failed (no code)', async () => {
    const svc = make({ senders: { email: { send: async () => { throw new Error('smtp down'); } } } });
    await expect(svc.request({ ...id, deliver: true })).resolves.toEqual({ resendAfterSec: 60 });
    await tick();
    const ev = await ctx.db.selectFrom('auth_audit_events').selectAll().where('type', '=', 'customer.otp_failed').execute();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.meta).toEqual({ purpose: 'login', kind: 'email' });
  });

  it('missing sender is handled like a failure', async () => {
    await make({ senders: {} }).request({ ...id, deliver: true });
    await tick();
    expect(await ctx.db.selectFrom('auth_audit_events').selectAll().where('type', '=', 'customer.otp_failed').execute()).toHaveLength(1);
  });

  it('resend cooldown from the latest row -> 429 rate_limited', async () => {
    const svc = make();
    await svc.request({ ...id, deliver: true });
    await expect(svc.request({ ...id, deliver: true })).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
    await ctx.db.updateTable('auth_customer_otps').set({ created_at: new Date(Date.now() - 61_000) }).execute();
    await expect(svc.request({ ...id, deliver: true })).resolves.toBeTruthy();
  });

  it('cooldown also applies with deliver:false (no enumeration signal)', async () => {
    const svc = make({}, new InMemoryRateLimiter());
    await svc.request({ ...id, deliver: false });
    await expect(svc.request({ ...id, deliver: false })).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
  });

  it('per identifier per hour', async () => {
    const svc = make({}, new InMemoryRateLimiter(), { resendSec: 1, perIdentifierPerHour: 2 });
    // cooldown key shares the limiter; use distinct purposes to dodge it
    await svc.request({ ...id, purpose: 'login', deliver: false });
    await svc.request({ ...id, purpose: 'reset', deliver: false });
    await expect(svc.request({ ...id, purpose: 'verify', deliver: false })).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
  });

  it('per ip per hour', async () => {
    const svc = make({}, new InMemoryRateLimiter(), { perIpPerHour: 2 });
    await svc.request({ kind: 'email', value: 'a@x.com', purpose: 'login', ip: '9.9.9.9', deliver: false });
    await svc.request({ kind: 'email', value: 'b@x.com', purpose: 'login', ip: '9.9.9.9', deliver: false });
    await expect(svc.request({ kind: 'email', value: 'c@x.com', purpose: 'login', ip: '9.9.9.9', deliver: false })).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(svc.request({ kind: 'email', value: 'd@x.com', purpose: 'login', ip: '8.8.8.8', deliver: false })).resolves.toBeTruthy();
  });
});
