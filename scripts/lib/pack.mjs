import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { readPackages } from './packages.mjs';

const run = promisify(execFile);

/** `pnpm pack` every published package into outDir (pnpm turns workspace: ranges into versions). Tarball paths, in publish order. */
export async function packAll(root, outDir) {
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  const files = [];
  for (const p of readPackages(root)) {
    await run('pnpm', ['pack', '--pack-destination', out], { cwd: join(root, 'packages', p.dir) });
    const file = join(out, `opencloudcms-${p.dir}-${p.json.version}.tgz`);
    if (!existsSync(file)) throw new Error(`pnpm pack did not produce ${file}`);
    files.push(file);
  }
  return files;
}

const DEP_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'];

function leaves(node, acc = []) {
  if (typeof node === 'string') acc.push(node);
  else if (node && typeof node === 'object') for (const v of Object.values(node)) leaves(v, acc);
  return acc;
}

/** Problems that would break an install of this tarball (empty = ok). */
export async function checkTarball(tgz) {
  const { stdout: list } = await run('tar', ['-tzf', tgz], { maxBuffer: 64 * 1024 * 1024 });
  const entries = new Set(list.split('\n').filter(Boolean).map((e) => e.replace(/^package\//, '')));
  const { stdout: raw } = await run('tar', ['-xzOf', tgz, 'package/package.json'], { maxBuffer: 16 * 1024 * 1024 });
  const pkg = JSON.parse(raw);
  const has = (p) => entries.has(p.replace(/^\.\//, ''));
  const problems = [];

  for (const field of DEP_FIELDS)
    for (const [name, range] of Object.entries(pkg[field] ?? {}))
      if (String(range).startsWith('workspace:')) problems.push(`${field}.${name} is ${range}`);
  for (const field of ['main', 'types'])
    if (pkg[field] && !has(pkg[field])) problems.push(`${field} missing: ${pkg[field]}`);
  const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
  for (const b of bins) if (!has(b)) problems.push(`bin missing: ${b}`);
  const targets = new Set(leaves(pkg.exports).filter((t) => t !== './package.json' && !t.includes('*')));
  for (const t of targets) if (!has(t)) problems.push(`exports target missing: ${t}`);
  // Subpath imports may map to bare package names (only ./ targets are files of this package).
  const imports = new Set(leaves(pkg.imports).filter((t) => t.startsWith('./') && !t.includes('*')));
  for (const t of imports) if (!has(t)) problems.push(`imports target missing: ${t}`);
  return problems;
}
