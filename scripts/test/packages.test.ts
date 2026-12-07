import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs helper
import { PACKAGES, readPackages } from '../lib/packages.mjs';

const root = path.resolve(__dirname, '../..');

describe('published package metadata', () => {
  const pkgs = readPackages(root) as Array<{ dir: string; path: string; json: any }>;

  it('lists the 9 packages in publish order', () => {
    expect(PACKAGES).toEqual(['schema', 'db', 'codegen', 'client', 'oauth2', 'assets', 'core', 'mcp', 'cli']);
    expect(pkgs.map((p) => p.dir)).toEqual(PACKAGES);
  });

  it('all packages share one version', () => {
    expect(new Set(pkgs.map((p) => p.json.version)).size).toBe(1);
  });

  for (const name of ['schema', 'db', 'codegen', 'client', 'oauth2', 'assets', 'core', 'mcp', 'cli']) {
    it(`${name} has npm metadata and a README`, () => {
      const { json } = pkgs.find((p) => p.dir === name)!;
      expect(json.name).toBe(`@opencloudcms/${name}`);
      expect(json.license).toBe('MIT');
      expect(json.publishConfig).toEqual({ access: 'public' });
      expect(json.engines).toEqual({ node: '>=22' });
      expect(json.repository).toEqual({ type: 'git', url: 'git+https://github.com/anhdev97/Open-CMS.git', directory: `packages/${name}` });
      expect(json.homepage).toBe('https://github.com/anhdev97/Open-CMS#readme');
      expect(json.bugs).toEqual({ url: 'https://github.com/anhdev97/Open-CMS/issues' });
      expect(fs.existsSync(path.join(root, 'packages', name, 'README.md'))).toBe(true);
    });
  }
});
