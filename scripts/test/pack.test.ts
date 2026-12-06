import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs helper
import { checkTarball } from '../lib/pack.mjs';

let tmp: string;
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-pack-'))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Builds a tarball laid out like `pnpm pack` (`package/...`) and returns its path. */
function tarball(pkg: object, files: string[]): string {
  const src = path.join(tmp, 'src');
  fs.rmSync(src, { recursive: true, force: true });
  fs.mkdirSync(path.join(src, 'package'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package', 'package.json'), JSON.stringify(pkg));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(src, 'package', f)), { recursive: true });
    fs.writeFileSync(path.join(src, 'package', f), '');
  }
  const out = path.join(tmp, `t${fs.readdirSync(tmp).length}.tgz`);
  execFileSync('tar', ['-czf', out, '-C', src, 'package']);
  return out;
}

const clean = {
  name: '@opencloudcms/core',
  version: '0.1.0',
  main: 'dist/index.js',
  types: 'dist/index.d.ts',
  exports: {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    './admin/theme.css': { style: './dist/admin/styles/theme.css', default: './dist/admin/styles/theme.css' },
    './package.json': './package.json',
  },
  dependencies: { '@opencloudcms/db': '0.1.0' },
};
const cleanFiles = ['dist/index.js', 'dist/index.d.ts', 'dist/admin/styles/theme.css'];

describe('checkTarball', () => {
  it('accepts a complete tarball', async () => {
    expect(await checkTarball(tarball(clean, cleanFiles))).toEqual([]);
  });
  it('reports workspace: ranges left in dependencies and peers', async () => {
    const t = tarball({ ...clean, dependencies: { '@opencloudcms/db': 'workspace:*' }, peerDependencies: { '@opencloudcms/client': 'workspace:^' } }, cleanFiles);
    expect(await checkTarball(t)).toEqual([
      'dependencies.@opencloudcms/db is workspace:*',
      'peerDependencies.@opencloudcms/client is workspace:^',
    ]);
  });
  it('reports exports targets missing from the tarball', async () => {
    const t = tarball(clean, ['dist/index.js', 'dist/index.d.ts']);
    expect(await checkTarball(t)).toEqual(['exports target missing: ./dist/admin/styles/theme.css']);
  });
  it('reports missing main, types and bin files', async () => {
    const t = tarball({ ...clean, exports: undefined, bin: { opencloudcms: 'bin/opencloudcms.js' } }, []);
    expect(await checkTarball(t)).toEqual([
      'main missing: dist/index.js',
      'types missing: dist/index.d.ts',
      'bin missing: bin/opencloudcms.js',
    ]);
  });
  it('reports subpath imports targets missing from the tarball', async () => {
    const t = tarball({ ...clean, imports: { '#tiptap-html': { node: './dist/tiptap-html.node.js', default: '@tiptap/html' } } }, cleanFiles);
    expect(await checkTarball(t)).toEqual(['imports target missing: ./dist/tiptap-html.node.js']);
  });
});
