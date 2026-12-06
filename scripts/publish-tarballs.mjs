#!/usr/bin/env node
// Release job (npm release spec §4.5): publishes the tarballs smoke-registry.mjs tested, in dependency order.
// Usage: GITHUB_REF_NAME=v0.2.0 PROVENANCE=true node scripts/publish-tarballs.mjs <dir>
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { assertTagMatches, orderTarballs, publishAll } from './lib/publish.mjs';

function exec(cmd, args) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
      process.stdout.write(d);
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      process.stderr.write(d);
    });
    child.on('error', rej);
    child.on('exit', (code) => res({ code: code ?? 1, stdout, stderr }));
  });
}

try {
  const dir = resolve(process.argv[2] ?? '');
  const files = orderTarballs(readdirSync(dir).filter((f) => f.endsWith('.tgz')).map((f) => join(dir, f)));
  const versions = files.map((f) => basename(f).replace(/^opencloudcms-[a-z0-9]+-/, '').replace(/\.tgz$/, ''));
  const version = assertTagMatches(process.env.GITHUB_REF_NAME ?? '', versions);
  const { published, skipped } = await publishAll(files, { provenance: process.env.PROVENANCE === 'true', exec });
  console.log(`\nv${version}: published ${published.length} (${published.join(', ') || '-'}), skipped ${skipped.length} (${skipped.join(', ') || '-'})`);
} catch (e) {
  console.error(`publish-tarballs: ${e.message}`);
  process.exit(1);
}
