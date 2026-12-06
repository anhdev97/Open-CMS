#!/usr/bin/env node
// Usage: pnpm release:version <version> — sets the version of the 8 published packages and dates the CHANGELOG.
// It does not commit, tag or push. See RELEASING.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bumpVersions, rotateChangelog } from './lib/release-version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!version) {
  console.error('Usage: pnpm release:version <version>   e.g. 0.2.0 or 0.2.0-beta.1');
  process.exit(1);
}
try {
  const changelog = join(root, 'CHANGELOG.md');
  const rotated = rotateChangelog(readFileSync(changelog, 'utf8'), version, new Date().toISOString().slice(0, 10));
  bumpVersions(root, version);
  writeFileSync(changelog, rotated);
} catch (e) {
  console.error(`release:version: ${e.message}`);
  process.exit(1);
}
console.log(`Packages set to ${version}, CHANGELOG dated. Review CHANGELOG.md, then:\n`);
console.log(`  git commit -am "release: v${version}" && git tag v${version} && git push --follow-tags`);
