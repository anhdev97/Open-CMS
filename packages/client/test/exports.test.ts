import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const pkgDir = path.resolve(__dirname, '..');

/** Resolve `@opencloudcms/client` (package self-reference) in a fresh Node with the given conditions. */
function resolveWith(conditions: string[]): string {
  const script = `process.stdout.write(import.meta.resolve('@opencloudcms/client'))`;
  const out = execFileSync(process.execPath, [...conditions.map((c) => `--conditions=${c}`), '--input-type=module', '-e', script], { cwd: pkgDir, encoding: 'utf8' });
  return new URL(out).pathname;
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
    const out = execFileSync(process.execPath, ['--conditions=react-server', '--input-type=module', '-e', `import { createClient } from '@opencloudcms/client'; process.stdout.write(typeof createClient)`], { cwd: pkgDir, encoding: 'utf8' });
    expect(out).toBe('function');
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
});
