import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomerService } from '../../src/customers/customer.service';
import { startTestDb } from '../support/db';

describe('CustomerService', () => {
  let ctx: Awaited<ReturnType<typeof startTestDb>>;
  let svc: CustomerService;
  beforeAll(async () => {
    ctx = await startTestDb();
    svc = new CustomerService(ctx.db);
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
