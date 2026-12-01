import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const pkgDir = path.resolve(__dirname, '..');

/** Resolve `@opencloudcms/client` (package self-reference) in a fresh Node with the given conditions. */
function resolveWith(conditions: string[]): string {
  const script = `process.stdout.write(import.meta.resolve('@opencloudcms/client'))`;
  const out = execFileSync(process.execPath, [...conditions.map((c) => `--conditions=${c}`), '--input-type=module', '-e', script], { cwd: pkgDir, encoding: 'utf8' });
  return new URL(out).pathname;
}

/**
 * Plain Node has no RSC bundler: under `react-server`, React has no `createContext`. A real bundler replaces every
 * `'use client'` module with client references, so emulate that with a resolve/load hook that stubs those files.
 */
function clientRefLoader(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occ-loader-'));
  fs.writeFileSync(
    path.join(dir, 'hooks.mjs'),
    [
      "import fs from 'node:fs';",
      'export async function load(url, ctx, next) {',
      "  if (url.startsWith('file:') && url.endsWith('.js')) {",
      "    const src = fs.readFileSync(new URL(url), 'utf8');",
      '    if (/^\\s*[\'"]use client[\'"]/.test(src)) {',
      '      const names = [...src.matchAll(/^export (?:function|const) (\\w+)/gm)].map((m) => m[1]);',
      "      const source = names.map((n) => `export const ${n} = () => { throw new Error('client reference'); };`).join('\\n');",
      "      return { format: 'module', shortCircuit: true, source };",
      '    }',
      '  }',
      '  return next(url, ctx);',
      '}',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'register.mjs'),
    `import { register } from 'node:module'; register(${JSON.stringify(pathToFileURL(path.join(dir, 'hooks.mjs')).href)});`,
  );
  return pathToFileURL(path.join(dir, 'register.mjs')).href;
}

describe('exports resolve per condition', () => {
  beforeAll(() => {
    execFileSync('pnpm', ['--filter', '@opencloudcms/client', 'build'], { cwd: path.resolve(pkgDir, '../..'), stdio: 'pipe' });
  }, 120_000);

  it('import → ESM index, and it loads', () => {
    expect(resolveWith([])).toBe(path.join(pkgDir, 'dist/esm/index.js'));
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `import { createClient, isApiError } from '@opencloudcms/client'; process.stdout.write(typeof createClient + typeof isApiError)`], { cwd: pkgDir, encoding: 'utf8' });
    expect(out).toBe('functionfunction');
  });

  it('react-server → server entry, and it loads', () => {
    const file = resolveWith(['react-server']);
    expect(file).toBe(path.join(pkgDir, 'dist/esm/server.js'));
    const out = execFileSync(process.execPath, ['--conditions=react-server', '--import', clientRefLoader(), '--input-type=module', '-e', `import { createClient, OpenCloudCmsProvider } from '@opencloudcms/client'; process.stdout.write(typeof createClient + typeof OpenCloudCmsProvider)`], { cwd: pkgDir, encoding: 'utf8' });
    expect(out).toBe('functionfunction');
  });

  it('require → CJS index works with require', () => {
    const req = createRequire(path.join(pkgDir, 'package.json'));
    expect(req.resolve('@opencloudcms/client')).toBe(path.join(pkgDir, 'dist/cjs/index.js'));
    const out = execFileSync(process.execPath, ['-e', `const c = require('@opencloudcms/client'); process.stdout.write(typeof c.createClient + typeof c.ApiError)`], { cwd: pkgDir, encoding: 'utf8' });
    expect(out).toBe('functionfunction');
  });

  it('types point at the ESM declarations', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    expect(Object.keys(pkg.exports['.'])[0]).toBe('types');
    expect(fs.existsSync(path.join(pkgDir, pkg.exports['.'].types))).toBe(true);
  });

  it("'use client' survives in the provider file (ESM and CJS), and the server build re-exports it from there", () => {
    for (const f of ['dist/esm/react/provider.js', 'dist/cjs/react/provider.js']) {
      // The directive prologue (CJS emits "use strict" first) must contain 'use client' before any statement.
      const prologue = fs.readFileSync(path.join(pkgDir, f), 'utf8').match(/^(?:\s*(['"])[^'"\n]+\1;?)+/)?.[0] ?? '';
      expect(prologue, f).toMatch(/['"]use client['"]/);
    }
    const server = fs.readFileSync(path.join(pkgDir, 'dist/esm/server.js'), 'utf8');
    expect(server).toMatch(/export \{ OpenCloudCmsProvider \} from '\.\/react\/provider\.js'/);
    const index = fs.readFileSync(path.join(pkgDir, 'dist/esm/index.js'), 'utf8');
    expect(index).toMatch(/from '\.\/react\/provider\.js'/);
  });

  it('browser build has no top-level next/* import', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
    for (const f of walk(path.join(pkgDir, 'dist/esm'))) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/^\s*import[^(]*from\s+['"]next\//m);
      expect(src, f).not.toMatch(/^\s*import\s+['"]next\//m);
    }
  });
});
