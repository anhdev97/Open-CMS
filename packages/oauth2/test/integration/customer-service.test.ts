import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomerService } from '../../src/customers/customer.service';
import { startTestDb } from '../support/db';

describe('CustomerService', () => {
  let ctx: Awaited<ReturnType<typeof startTestDb>>;
  let svc: CustomerService;
  beforeAll(async () => {
    ctx = await startTestDb();
    svc = new CustomerService(ctx.db, { storefront: { phoneRegion: 'VN' } } as never);
  });
  afterAll(() => ctx.stop());

  it('creates and finds by identifier / id', async () => {
    const c = await svc.createWithIdentifier({ kind: 'email', value: 'a@x.com', name: 'A' }, true);
    expect(c).toMatchObject({ name: 'A', status: 'active', hasPassword: false });
    expect(c.identifiers).toMatchObject([{ kind: 'email', value: 'a@x.com', verified: true }]);
    const f = await svc.findByIdentifier('email', 'a@x.com');
    expect(f?.id).toBe(c.id);
    expect(f?.passwordHash).toBeNull();
    expect(await svc.findById(c.id)).toEqual(c);
    expect(await svc.findByIdentifier('email', 'none@x.com')).toBeUndefined();
  });

  it('rejects a duplicate identifier across customers', async () => {
    await svc.createWithIdentifier({ kind: 'phone', value: '+84912345678' }, true);
    await expect(svc.createWithIdentifier({ kind: 'phone', value: '+84912345678' }, false)).rejects.toMatchObject({ status: 409 });
    const other = await svc.createWithIdentifier({ kind: 'email', value: 'o@x.com' }, true);
    await expect(svc.addIdentifier(other.id, 'phone', '+84912345678')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses removing the last verified identifier', async () => {
    const c = await svc.createWithIdentifier({ kind: 'email', value: 'last@x.com' }, true);
    await expect(svc.removeIdentifier(c.id, c.identifiers[0]!.id)).rejects.toMatchObject({ code: 'last_identifier', status: 409 });
    const withPhone = await svc.addIdentifier(c.id, 'phone', '+84900000001'); // unverified
    const phoneId = withPhone.identifiers.find((i) => i.kind === 'phone')!.id;
    // still the only verified one is the email
    await expect(svc.removeIdentifier(c.id, c.identifiers[0]!.id)).rejects.toMatchObject({ code: 'last_identifier' });
    await svc.markVerified(phoneId);
    const after = await svc.removeIdentifier(c.id, c.identifiers[0]!.id);
    expect(after.identifiers.map((i) => i.kind)).toEqual(['phone']);
  });

  it('sets password, status, name, login and lists', async () => {
    const c = await svc.createWithIdentifier({ kind: 'email', value: 'list-me@x.com' }, true);
    await svc.setPassword(c.id, 'hash');
    await svc.setStatus(c.id, 'disabled');
    await svc.setName(c.id, 'Zed');
    await svc.touchLogin(c.id);
    expect(await svc.findById(c.id)).toMatchObject({ hasPassword: true, status: 'disabled', name: 'Zed' });
    const l = await svc.list({ q: 'list-me', limit: 10, offset: 0 });
    expect(l.total).toBe(1);
    expect(l.items[0]!.id).toBe(c.id);
    expect((await svc.list({ limit: 2, offset: 0 })).items).toHaveLength(2);
  });
});

describe('CustomerService.list phone search', () => {
  let ctx: Awaited<ReturnType<typeof startTestDb>>;
  beforeAll(async () => {
    ctx = await startTestDb();
  });
  afterAll(() => ctx.stop());

  it('uses storefront.phoneRegion and matches the national number by prefix only', async () => {
    const us = new CustomerService(ctx.db, { storefront: { phoneRegion: 'US' } } as never);
    const vn = new CustomerService(ctx.db, { storefront: { phoneRegion: 'VN' } } as never);
    const usPhone = await us.createWithIdentifier({ kind: 'phone', value: '+14155552671' }, true);
    const vnPhone = await us.createWithIdentifier({ kind: 'phone', value: '+84912345678' }, true);
    const ids = async (s: CustomerService, q: string) => (await s.list({ q, limit: 50, offset: 0 })).items.map((c) => c.id);
    // A full local US number is normalized with the configured region (US), not VN.
    expect(await ids(us, '(415) 555-2671')).toEqual([usPhone.id]);
    // National-number prefix in the configured region.
    expect(await ids(us, '415 555')).toEqual([usPhone.id]);
    expect(await ids(vn, '0912')).toEqual([vnPhone.id]);
    // Digits in the middle of a number no longer match ("contains" was too broad).
    expect(await ids(vn, '345678')).toEqual([]);
    expect(await ids(us, '5552671')).toEqual([]);
  });
});
