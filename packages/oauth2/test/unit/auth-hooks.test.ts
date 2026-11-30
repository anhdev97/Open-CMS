import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthHookError, AuthHookRunner, defineAuthHooks } from '../../src/customers/auth-hooks';
import { AuthError } from '../../src/errors';

const ctx = { db: {} as never };
const input = { identifier: { kind: 'email' as const, value: 'a@b.com' } };

describe('AuthHookRunner', () => {
  it('chains beforeSignUp modifications in order', async () => {
    const seen: unknown[] = [];
    const runner = new AuthHookRunner([
      defineAuthHooks({ beforeSignUp: (i) => { seen.push(i.name); return { name: 'one' }; } }),
      defineAuthHooks({ beforeSignUp: (i) => { seen.push(i.name); return { name: `${i.name}+two` }; } }),
      defineAuthHooks({}),
    ]);
    const out = await runner.beforeSignUp({ ...input, name: 'orig' }, ctx);
    expect(seen).toEqual(['orig', 'one']);
    expect(out.name).toBe('one+two');
    expect(out.identifier).toEqual(input.identifier);
  });

  it('maps AuthHookError to AuthError 422', async () => {
    const runner = new AuthHookRunner([defineAuthHooks({ beforeSignUp: () => { throw new AuthHookError('blocked', 'nope'); } })]);
    const e = await runner.beforeSignUp(input, ctx).catch((x) => x);
    expect(e).toBeInstanceOf(AuthError);
    expect(e).toMatchObject({ code: 'blocked', status: 422, message: 'nope' });
  });

  it('after() with a throwing hook resolves, logs and still runs later hooks', async () => {
    const err = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const later = vi.fn();
    const runner = new AuthHookRunner([
      defineAuthHooks({ afterSignUp: () => { throw new Error('boom'); } }),
      defineAuthHooks({ afterSignUp: later }),
    ]);
    const c = { id: '1', name: null, status: 'active' as const, hasPassword: false, identifiers: [] };
    await expect(runner.after('afterSignUp', c, ctx)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledOnce();
    expect(later).toHaveBeenCalledWith(c, ctx);
    err.mockRestore();
  });
});
