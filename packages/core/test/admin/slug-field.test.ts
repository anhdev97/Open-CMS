// Slug input of the entry form (collection list spec §2, plan Task 7).
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../admin/src/lib/api-error';
import type { ContentTypeDefinition, FieldDefinition } from '../../admin/src/lib/types';
import { generatedSlug, slugFollowsPattern, slugSources } from '../../admin/src/pages/content/SlugField';
import { entrySchema, fieldIssues, writableBody } from '../../admin/src/pages/content/useEntry';

const fld = (name: string, kind: FieldDefinition['kind'], options: Record<string, unknown> = {}, extra: Partial<FieldDefinition> = {}): FieldDefinition => ({
  id: `fld_${name}`, name, kind, required: false, localizable: false, indexed: false, unique: false, options, ...extra,
});
const def: ContentTypeDefinition = {
  id: 'ct_product', apiId: 'product', displayName: 'Product',
  fields: [fld('name', 'text'), fld('slug', 'slug', { pattern: '{name}' }, { required: true }), fld('code', 'slug')],
};

describe('entry form slug', () => {
  it('a pattern slug shows the generated value; Regenerate sends an empty value', () => {
    expect(generatedSlug(def.fields[1]!, { name: 'Áo Thun Trắng' }, null, 'vi-VN')).toBe('ao-thun-trang');
    expect(writableBody(def, { name: 'Áo', slug: '', code: 'x' })).toEqual({ name: 'Áo', slug: '' });
  });

  it('a slug without a pattern is the entry id and never sent', () => {
    expect(generatedSlug(def.fields[2]!, {}, 'doc-1', 'en-US')).toBe('doc-1');
    expect(writableBody(def, { name: 'A', slug: 'a', code: 'doc-1' })).toEqual({ name: 'A', slug: 'a' });
  });

  it('a required slug may be left empty (the server fills it)', () => {
    expect(entrySchema(def).safeParse({ name: 'A', slug: '' }).success).toBe(true);
  });

  it('slug_taken shows inline on the slug field', () => {
    const e = new ApiError(422, 'slug_taken', 'Slug "a" is already used by another entry', [{ path: 'slug', message: 'already used' }]);
    expect(fieldIssues(def, e)).toEqual([{ field: def.fields[1], message: 'Another entry already uses this slug.' }]);
  });
});

describe('slug hint follows the server rule (B1)', () => {
  const slug = def.fields[1]!;
  const saved = { slug: 'old-name', values: { name: 'Old Name' } };
  const follows = (current: string, live: Record<string, unknown>, s = saved, f = slug) => slugFollowsPattern(f, current, s, live, 'doc-1', 'en-US');

  it('an untouched generated slug still follows after a source field is edited', () => {
    expect(follows('old-name', { name: 'Old Name' })).toBe(true);
    expect(follows('old-name', { name: 'New Name' })).toBe(true);
    // A numeric suffix from a duplicate is generated too.
    expect(follows('old-name-2', { name: 'New Name' }, { slug: 'old-name-2', values: { name: 'Old Name' } })).toBe(true);
  });

  it('a stored slug that is not the saved pattern result is custom', () => {
    const custom = { slug: 'my-own', values: { name: 'Old Name' } };
    expect(follows('my-own', { name: 'Old Name' }, custom)).toBe(false);
    expect(follows('my-own', { name: 'My Own' }, custom)).toBe(false);
    expect(follows('old-name-x', { name: 'Old Name' }, { slug: 'old-name-x', values: { name: 'Old Name' } })).toBe(false);
  });

  it('a value typed in the form follows only when it is the current pattern result; empty always follows', () => {
    expect(follows('new-name', { name: 'New Name' })).toBe(true);
    expect(follows('something', { name: 'New Name' })).toBe(false);
    expect(follows('', { name: 'New Name' })).toBe(true);
  });

  it('{id6} slugs follow with 6 or 8 id characters', () => {
    const f = fld('slug', 'slug', { pattern: '{name}-{id6}' });
    const id = '3f9a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e5f';
    const s8 = { slug: 'old-3f9a2c1e', values: { name: 'Old' } };
    expect(slugFollowsPattern(f, 'old-3f9a2c1e', s8, { name: 'New' }, id, 'en-US')).toBe(true);
    expect(slugFollowsPattern(f, 'old-3f9a2c', { ...s8, slug: 'old-3f9a2c' }, { name: 'New' }, id, 'en-US')).toBe(true);
  });

  it('slugSources lists the pattern fields', () => {
    expect(slugSources(slug, def)).toEqual(['name']);
    expect(slugSources(def.fields[2]!, def)).toEqual([]);
    expect(slugSources(fld('s', 'slug', { pattern: '{id}' }), def)).toEqual([]);
  });
});
