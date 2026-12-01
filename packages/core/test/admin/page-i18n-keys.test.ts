import * as fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { enUS } from '../../admin/src/i18n/messages/en-US';

type Tree = { [k: string]: string | Tree };

const lookup = (key: string): unknown => key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Tree)[k] : undefined), enUS as unknown as Tree);

describe.each(['CorsSettings', 'CustomerSignIn'])('%s page translation keys', (page) => {
  it('only uses t() keys that exist in the en-US bundle', () => {
    const src = fs.readFileSync(new URL(`../../admin/src/pages/${page}.tsx`, import.meta.url), 'utf8');
    const keys = [...src.matchAll(/\bt\(\s*(['"])([\w.-]+)\1/g)].map((m) => m[2]!);
    expect(keys.length).toBeGreaterThan(5);
    const missing = keys.filter((k) => typeof lookup(k) !== 'string');
    expect(missing).toEqual([]);
  });
});
