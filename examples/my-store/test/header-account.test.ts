import { describe, expect, it } from 'vitest';
import { accountLabel } from '../src/blocks/header-account/account-label';
import blocks from '../src/blocks';
import storeHeader from '../src/blocks/store-header/store-header.block';

const customer = (name: string | null, identifiers: [kind: 'email' | 'phone', value: string][] = []) => ({
  id: 'c1',
  name,
  identifiers: identifiers.map(([kind, value], i) => ({ id: `i${i}`, kind, value, verified: true })),
});

describe('header account menu', () => {
  it('labels the signed-in customer by name, else phone, else email', () => {
    expect(accountLabel(customer('  An  ', [['phone', '+84912345678']]))).toBe('An');
    expect(accountLabel(customer(null, [['email', 'a@b.vn'], ['phone', '+84912345678']]))).toBe('+84912345678');
    expect(accountLabel(customer('   ', [['email', 'a@b.vn']]))).toBe('a@b.vn');
    expect(accountLabel(customer(null))).toBe('');
  });

  it('HeaderAccount is registered and StoreHeader has a slot for it', () => {
    const def = blocks.list.find((d) => d.name === 'HeaderAccount');
    expect(def?.label).toEqual({ 'en-US': 'Header account', 'vi-VN': 'Tài khoản (đầu trang)' });
    const slot = (storeHeader.fields as Record<string, { kind: string; allow?: string[] }>).slot;
    expect(slot?.kind).toBe('slot');
    expect(slot?.allow).toEqual(['HeaderAccount']);
  });
});
