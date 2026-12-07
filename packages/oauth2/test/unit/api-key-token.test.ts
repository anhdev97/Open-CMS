import { describe, expect, it } from 'vitest';
import { generateApiKey, hashSecret, parseApiKey } from '../../src/api-keys/token';

describe('api key token', () => {
  it('round-trips generate -> parse', () => {
    const k = generateApiKey();
    expect(k.token).toMatch(/^occ_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    const p = parseApiKey(k.token);
    expect(p?.prefix).toBe(k.prefix);
    expect(hashSecret(p!.secret)).toBe(k.secretHash);
  });

  it('rejects malformed input', () => {
    expect(parseApiKey('occ_ABCDEFGH_x')).toBeNull();
    expect(parseApiKey(`Bearer ${generateApiKey().token}`)).toBeNull();
    expect(parseApiKey('')).toBeNull();
    expect(parseApiKey(`${generateApiKey().token}x`)).toBeNull();
  });

  it('generates distinct keys', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.token).not.toBe(b.token);
    expect(a.secretHash).not.toBe(b.secretHash);
  });
});
