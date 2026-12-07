import { describe, expect, it } from 'vitest';
import { defineContentType, f } from '@opencloudcms/schema';
import { planHashOf } from '../../src/schema-builder';

const def = defineContentType({ id: 'ct_hash01', apiId: 'thing', displayName: 'Thing', fields: { name: f.text({ id: 'fld_hash01' }) } });

describe('planHashOf', () => {
  it('is equal for the same change with keys in a different order', () => {
    const a = planHashOf({ upsert: def }, ['x']);
    const reordered = JSON.parse(JSON.stringify(def), (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
    expect(planHashOf({ upsert: reordered }, ['x'])).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
  it('differs when the summary differs', () => {
    expect(planHashOf({ upsert: def }, ['x'])).not.toBe(planHashOf({ upsert: def }, ['y']));
  });
  it('differs when the change differs', () => {
    expect(planHashOf({ upsert: def }, ['x'])).not.toBe(planHashOf({ removeId: def.id }, ['x']));
  });
});
