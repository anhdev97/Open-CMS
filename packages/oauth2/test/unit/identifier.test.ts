import { describe, expect, it } from 'vitest';
import { normalizeIdentifier } from '../../src/customers/identifier';

describe('normalizeIdentifier', () => {
  it.each(['0912 345 678', '+84912345678', '84912345678'])('phone %s -> E.164', (raw) => {
    expect(normalizeIdentifier(raw, 'VN')).toEqual({ kind: 'phone', value: '+84912345678' });
  });
  it('trims and lower-cases email', () => {
    expect(normalizeIdentifier(' A@B.com ', 'VN')).toEqual({ kind: 'email', value: 'a@b.com' });
  });
  it.each(['abc', '', '123', 'a@', '@b.com', 'a b@c.com'])('invalid %j -> null', (raw) => {
    expect(normalizeIdentifier(raw, 'VN')).toBeNull();
  });
});
